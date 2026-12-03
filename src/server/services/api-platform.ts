import { createHash, createHmac, randomBytes, timingSafeEqual } from "crypto";
import { db } from "@/server/db";
import { audit, j } from "@/server/audit";
import { badRequest, notFound } from "@/server/http";
import type { SessionUser } from "@/server/permissions";

/**
 * Developer platform — org-scoped API keys and outbound webhooks, stored in
 * ServerSetting rows (no migration). Keys are shown once and stored only as
 * SHA-256 hashes; webhook payloads are HMAC-SHA256 signed with a per-subscription
 * secret. Delivery is fire-and-forget with retries processed by the cron seam.
 */

const KEY_PREFIX = "chms_live_";
export const API_SCOPES = ["people:read", "groups:read", "events:read", "giving:read", "documents:read"] as const;
export type ApiScope = (typeof API_SCOPES)[number];
export const WEBHOOK_EVENTS = [
  "person.created", "donation.created", "event.registration.created",
] as const;

interface ApiKey {
  id: string;
  name: string;
  prefix: string;
  hash: string;
  scopes: ApiScope[];
  createdAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
}
interface Webhook {
  id: string;
  url: string;
  events: string[];
  secret: string;
  enabled: boolean;
  createdAt: string;
}
interface Delivery {
  id: string;
  webhookId: string;
  event: string;
  payload: string;
  status: "pending" | "delivered" | "failed";
  attempts: number;
  lastError: string | null;
  nextAt: string;
  createdAt: string;
}

const keyFor = (orgId: string, name: "keys" | "hooks" | "deliveries") => `api:${name}:${orgId}`;

async function read<T>(orgId: string, name: "keys" | "hooks" | "deliveries"): Promise<T> {
  const row = await db.serverSetting.findUnique({ where: { key: keyFor(orgId, name) } });
  return j<T>(row?.value, [] as T);
}
async function write<T>(orgId: string, name: "keys" | "hooks" | "deliveries", value: T): Promise<void> {
  await db.serverSetting.upsert({
    where: { key: keyFor(orgId, name) },
    create: { key: keyFor(orgId, name), value: JSON.stringify(value) },
    update: { value: JSON.stringify(value) },
  });
}

function assertAdmin(user: SessionUser) {
  if (!user.permissions.includes("admin.manage") && !user.permissions.includes("*")) {
    throw badRequest("Developer settings require admin.manage.");
  }
}

const hash = (v: string) => createHash("sha256").update(v).digest("hex");

export async function listKeys(user: SessionUser) {
  assertAdmin(user);
  const keys = await read<ApiKey[]>(user.orgId, "keys");
  return keys.map((k) => ({
    id: k.id, name: k.name, prefix: k.prefix, scopes: k.scopes,
    createdAt: k.createdAt, lastUsedAt: k.lastUsedAt, revoked: !!k.revokedAt,
  }));
}

export async function createKey(user: SessionUser, input: { name?: string; scopes?: string[] }) {
  assertAdmin(user);
  const name = String(input.name ?? "").trim().slice(0, 80);
  if (!name) throw badRequest("Give the key a name.");
  const scopes = (input.scopes ?? []).filter((s): s is ApiScope => (API_SCOPES as readonly string[]).includes(s));
  if (!scopes.length) throw badRequest("Pick at least one API scope.");
  const plain = `${KEY_PREFIX}${randomBytes(24).toString("base64url")}`;
  const key: ApiKey = {
    id: `key_${randomUUIDShort()}`,
    name,
    prefix: plain.slice(0, 18),
    hash: hash(plain),
    scopes,
    createdAt: new Date().toISOString(),
    lastUsedAt: null,
    revokedAt: null,
  };
  const keys = await read<ApiKey[]>(user.orgId, "keys");
  await write(user.orgId, "keys", [key, ...keys].slice(0, 50));
  await audit({
    orgId: user.orgId, actor: user, action: "api.key.create", entityType: "api_key", entityId: key.id,
    after: { name, scopes },
  });
  // Returned exactly once — the plaintext cannot be recovered later.
  return { ...key, token: plain };
}

function randomUUIDShort() {
  return randomBytes(12).toString("hex");
}

export async function revokeKey(user: SessionUser, id: string) {
  assertAdmin(user);
  const keys = await read<ApiKey[]>(user.orgId, "keys");
  const key = keys.find((k) => k.id === id);
  if (!key) throw notFound("API key not found.");
  key.revokedAt = new Date().toISOString();
  await write(user.orgId, "keys", keys);
  await audit({
    orgId: user.orgId, actor: user, action: "api.key.revoke", entityType: "api_key", entityId: id,
  });
  return { ok: true };
}

/** Resolve a bearer token across orgs and stamp lastUsedAt. */
export async function authenticateKey(token: string): Promise<{ orgId: string; scopes: ApiScope[] } | null> {
  const candidate = String(token ?? "").trim();
  if (!candidate.startsWith(KEY_PREFIX)) return null;
  const digest = hash(candidate);
  const rows = await db.serverSetting.findMany({ where: { key: { startsWith: "api:keys:" } } });
  for (const row of rows) {
    const keys = j<ApiKey[]>(row.value, []);
    const match = keys.find((k) => {
      const a = Buffer.from(k.hash);
      const b = Buffer.from(digest);
      return !k.revokedAt && a.length === b.length && timingSafeEqual(a, b);
    });
    if (match) {
      match.lastUsedAt = new Date().toISOString();
      await write(row.key.slice("api:keys:".length), "keys", keys);
      return { orgId: row.key.slice("api:keys:".length), scopes: match.scopes };
    }
  }
  return null;
}

// ── webhooks ─────────────────────────────────────────────────────────────────

export async function listWebhooks(user: SessionUser) {
  assertAdmin(user);
  const hooks = await read<Webhook[]>(user.orgId, "hooks");
  const deliveries = await read<Delivery[]>(user.orgId, "deliveries");
  return {
    hooks: hooks.map((h) => ({
      id: h.id, url: h.url, events: h.events, enabled: h.enabled, createdAt: h.createdAt,
      delivered: deliveries.filter((d) => d.webhookId === h.id && d.status === "delivered").length,
      failed: deliveries.filter((d) => d.webhookId === h.id && d.status === "failed").length,
    })),
    deliveries: deliveries.slice(0, 30).map((d) => ({
      id: d.id, event: d.event, status: d.status, attempts: d.attempts,
      lastError: d.lastError, createdAt: d.createdAt,
    })),
  };
}

export async function createWebhook(user: SessionUser, input: { url?: string; events?: string[] }) {
  assertAdmin(user);
  let url: URL;
  try { url = new URL(String(input.url ?? "")); } catch { throw badRequest("Enter a valid HTTPS webhook URL."); }
  if (url.protocol !== "https:" && !(process.env.NODE_ENV !== "production" && url.protocol === "http:")) {
    throw badRequest("Webhook URLs must use HTTPS.");
  }
  const events = (input.events ?? []).filter((e): e is string => (WEBHOOK_EVENTS as readonly string[]).includes(e));
  if (!events.length) throw badRequest("Pick at least one event.");
  const hook: Webhook = {
    id: `whk_${randomUUIDShort()}`,
    url: url.toString(),
    events,
    secret: `whsec_${randomBytes(24).toString("hex")}`,
    enabled: true,
    createdAt: new Date().toISOString(),
  };
  const hooks = await read<Webhook[]>(user.orgId, "hooks");
  await write(user.orgId, "hooks", [hook, ...hooks].slice(0, 30));
  await audit({
    orgId: user.orgId, actor: user, action: "api.webhook.create", entityType: "webhook", entityId: hook.id,
    after: { url: hook.url, events },
  });
  return { ...hook }; // secret shown once at creation
}

export async function toggleWebhook(user: SessionUser, id: string, enabled: boolean) {
  assertAdmin(user);
  const hooks = await read<Webhook[]>(user.orgId, "hooks");
  const hook = hooks.find((h) => h.id === id);
  if (!hook) throw notFound("Webhook not found.");
  hook.enabled = !!enabled;
  await write(user.orgId, "hooks", hooks);
  return { ok: true };
}

export async function deleteWebhook(user: SessionUser, id: string) {
  assertAdmin(user);
  const hooks = await read<Webhook[]>(user.orgId, "hooks");
  if (!hooks.some((h) => h.id === id)) throw notFound("Webhook not found.");
  await write(user.orgId, "hooks", hooks.filter((h) => h.id !== id));
  await audit({ orgId: user.orgId, actor: user, action: "api.webhook.delete", entityType: "webhook", entityId: id });
  return { ok: true };
}

function sign(body: string, secret: string) {
  return createHmac("sha256", secret).update(body).digest("hex");
}

async function deliver(delivery: Delivery, hook: Webhook, orgId: string): Promise<boolean> {
  const body = JSON.stringify({
    id: delivery.id,
    type: delivery.event,
    createdAt: new Date().toISOString(),
    data: JSON.parse(delivery.payload),
  });
  try {
    const res = await fetch(hook.url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-churchos-event": delivery.event,
        "x-churchos-signature": `sha256=${sign(body, hook.secret)}`,
        "user-agent": "ChurchOS-Webhooks/1.0",
      },
      body,
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return true;
  } catch (e) {
    delivery.lastError = e instanceof Error ? e.message.slice(0, 250) : "delivery failed";
    return false;
  }
}

/** Fire-and-forget fan-out to every active subscription for this event. */
export function emitEvent(orgId: string, event: string, payload: Record<string, unknown>): void {
  void (async () => {
    const hooks = await read<Webhook[]>(orgId, "hooks");
    const eligible = hooks.filter((h) => h.enabled && h.events.includes(event));
    if (!eligible.length) return;
    const deliveries = await read<Delivery[]>(orgId, "deliveries");
    for (const hook of eligible) {
      const delivery: Delivery = {
        id: `del_${randomUUIDShort()}`,
        webhookId: hook.id,
        event,
        payload: JSON.stringify(payload),
        status: "pending",
        attempts: 0,
        lastError: null,
        nextAt: new Date().toISOString(),
        createdAt: new Date().toISOString(),
      };
      deliveries.unshift(delivery);
      const ok = await deliver(delivery, hook, orgId);
      delivery.attempts = 1;
      delivery.status = ok ? "delivered" : "failed";
      if (!ok) delivery.nextAt = new Date(Date.now() + 5 * 60_000).toISOString();
    }
    await write(orgId, "deliveries", deliveries.slice(0, 200));
  })().catch(() => undefined);
}

/** Retry failed deliveries (max 5 attempts). Called from the cron seam. */
export async function processWebhookRetries(): Promise<{ retried: number; delivered: number }> {
  const rows = await db.serverSetting.findMany({ where: { key: { startsWith: "api:hooks:" } } });
  let retried = 0;
  let delivered = 0;
  for (const row of rows) {
    const orgId = row.key.slice("api:hooks:".length);
    const hooks = await read<Webhook[]>(orgId, "hooks");
    const deliveries = await read<Delivery[]>(orgId, "deliveries");
    const now = Date.now();
    const due = deliveries.filter((d) => d.status === "failed" && d.attempts < 5 && new Date(d.nextAt).getTime() <= now);
    for (const d of due) {
      const hook = hooks.find((h) => h.id === d.webhookId);
      if (!hook || !hook.enabled) continue;
      retried++;
      d.attempts++;
      if (await deliver(d, hook, orgId)) { d.status = "delivered"; delivered++; }
      else d.nextAt = new Date(now + d.attempts * 10 * 60_000).toISOString();
    }
    if (due.length) await write(orgId, "deliveries", deliveries);
  }
  return { retried, delivered };
}

// ── public read API ──────────────────────────────────────────────────────────

export async function publicQuery(
  orgId: string,
  scopes: ApiScope[],
  path: string[],
  query: URLSearchParams,
): Promise<{ error?: string; status?: number; data?: unknown }> {
  const take = Math.min(100, Math.max(1, Number(query.get("limit") ?? 25)));
  const skip = Math.max(0, Number(query.get("offset") ?? 0));
  switch (path.join("/")) {
    case "people": {
      if (!scopes.includes("people:read")) return { error: "missing_scope", status: 403 };
      const items = await db.person.findMany({
        where: { orgId, deletedAt: null, status: { notIn: ["archived", "deceased"] } },
        select: { id: true, firstName: true, lastName: true, email: true, phone: true, lifecycleStage: true, createdAt: true },
        orderBy: { createdAt: "desc" }, take, skip,
      });
      return { data: { items, limit: take, offset: skip } };
    }
    case "groups": {
      if (!scopes.includes("groups:read")) return { error: "missing_scope", status: 403 };
      const items = await db.group.findMany({
        where: { orgId, deletedAt: null, isConfidential: false },
        select: { id: true, name: true, type: true, meetingDay: true, meetingTime: true, locationText: true },
        orderBy: { name: "asc" }, take, skip,
      });
      return { data: { items, limit: take, offset: skip } };
    }
    case "events": {
      if (!scopes.includes("events:read")) return { error: "missing_scope", status: 403 };
      const items = await db.event.findMany({
        where: { orgId, status: { not: "cancelled" }, startsAt: { gte: new Date() } },
        select: { id: true, name: true, kind: true, startsAt: true, endsAt: true, roomText: true, registrationEnabled: true },
        orderBy: { startsAt: "asc" }, take, skip,
      });
      return { data: { items, limit: take, offset: skip } };
    }
    case "documents": {
      if (!scopes.includes("documents:read")) return { error: "missing_scope", status: 403 };
      const items = await db.document.findMany({
        where: { orgId, deletedAt: null, accessLevel: "public", status: "published", scanStatus: "clean" },
        select: { id: true, title: true, category: true, updatedAt: true },
        orderBy: { updatedAt: "desc" }, take, skip,
      });
      return { data: { items, limit: take, offset: skip } };
    }
    case "giving/donations": {
      if (!scopes.includes("giving:read")) return { error: "missing_scope", status: 403 };
      const items = await db.donation.findMany({
        where: { orgId, status: { notIn: ["failed", "reversed"] } },
        select: { id: true, amountCents: true, currency: true, method: true, receivedOn: true, source: true },
        orderBy: { receivedOn: "desc" }, take, skip,
      });
      return { data: { items, limit: take, offset: skip } };
    }
    default:
      return { error: "not_found", status: 404 };
  }
}
