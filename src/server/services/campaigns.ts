import { createHash, createHmac, randomUUID, timingSafeEqual } from "crypto";
import { db } from "@/server/db";
import { audit, j } from "@/server/audit";
import { badRequest, forbidden, notFound } from "@/server/http";
import { canSendChannel, type SessionUser } from "@/server/permissions";
import { deliverEmail, deliverSms, emailActive, smsActive } from "@/server/services/integrations";
import { resolveAudience, type Segment } from "@/server/services/comms";

/**
 * Comms campaigns — reusable templates, per-recipient personalization, tracked
 * links, open pixels and one-click unsubscribe, without a schema migration:
 *   • templates and append-only engagement events live in org-scoped ServerSetting rows
 *   • a campaign itself is a normal Message (templateKey = "campaign:<id>") with
 *     normal MessageRecipient rows, so delivery stats reuse the existing ledger
 *
 * All tokens are HMAC-signed and org-scoped; a guessed or tampered token cannot
 * redirect anywhere or opt anyone out. Public tracking endpoints re-verify the
 * signature on every request.
 */

const TEMPLATE_CAP = 50;
const EVENT_CAP = 5000;
const SEND_CAP = 500;

export interface CampaignTemplate {
  id: string;
  name: string;
  subject: string;
  bodyText: string;
  category: "operational" | "marketing";
  createdAt: string;
}

interface CampaignEvent {
  id: string;
  messageId: string;
  recipientId: string;
  type: "open" | "click" | "unsubscribe";
  url?: string;
  at: string;
}

type TrackPayload =
  | { t: "click"; orgId: string; messageId: string; recipientId: string; url: string }
  | { t: "open"; orgId: string; messageId: string; recipientId: string }
  | { t: "unsubscribe"; orgId: string; messageId: string; recipientId: string; channel: string; category: string };

// Prefer an explicit secret; derive from AUTH_SECRET, then DATABASE_URL (both
// deployment-specific) — never a value everyone can read in the source tree.
const secret = () =>
  process.env.CAMPAIGN_TOKEN_SECRET
  || process.env.AUTH_SECRET
  || createHash("sha256").update(`churchos-campaign|${process.env.DATABASE_URL ?? "dev"}`).digest("hex");

export function createCampaignToken(payload: TrackPayload): string {
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const sig = createHmac("sha256", secret()).update(body).digest("base64url");
  return `${body}.${sig}`;
}

export function verifyToken(token: string): TrackPayload {
  const [body, sig] = String(token ?? "").split(".");
  if (!body || !sig) throw badRequest("Invalid tracking link.");
  const expected = createHmac("sha256", secret()).update(body).digest("base64url");
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) throw badRequest("Invalid tracking link.");
  try {
    return JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as TrackPayload;
  } catch {
    throw badRequest("Invalid tracking link.");
  }
}

async function readJson<T>(orgId: string, name: "templates" | "events"): Promise<T[]> {
  const row = await db.serverSetting.findUnique({ where: { key: `campaign:${name}:${orgId}` } });
  return j<T[]>(row?.value, []);
}

async function writeJson<T>(orgId: string, name: "templates" | "events", value: T[]): Promise<void> {
  await db.serverSetting.upsert({
    where: { key: `campaign:${name}:${orgId}` },
    create: { key: `campaign:${name}:${orgId}`, value: JSON.stringify(value) },
    update: { value: JSON.stringify(value) },
  });
}

function assertWrite(user: SessionUser) {
  if (!canSendChannel(user, "email") && !canSendChannel(user, "sms")) {
    throw forbidden("Managing campaigns requires an email or SMS send permission.");
  }
}

// ── templates ────────────────────────────────────────────────────────────────

export async function listTemplates(user: SessionUser): Promise<CampaignTemplate[]> {
  return readJson<CampaignTemplate>(user.orgId, "templates");
}

export async function createTemplate(
  user: SessionUser,
  input: { name?: string; subject?: string; bodyText?: string; category?: string },
): Promise<CampaignTemplate[]> {
  assertWrite(user);
  const name = String(input.name ?? "").trim().slice(0, 80);
  const subject = String(input.subject ?? "").trim().slice(0, 180);
  const bodyText = String(input.bodyText ?? "").trim().slice(0, 8000);
  if (!name || !bodyText) throw badRequest("A template needs a name and content.");
  const all = await readJson<CampaignTemplate>(user.orgId, "templates");
  const template: CampaignTemplate = {
    id: `tpl_${randomUUID()}`,
    name,
    subject: subject || name,
    bodyText,
    category: input.category === "marketing" ? "marketing" : "operational",
    createdAt: new Date().toISOString(),
  };
  const next = [template, ...all].slice(0, TEMPLATE_CAP);
  await writeJson(user.orgId, "templates", next);
  await audit({
    orgId: user.orgId, actor: user, action: "campaign.template.create",
    entityType: "campaign_template", entityId: template.id,
    after: { name, category: template.category },
  });
  return next;
}

export async function deleteTemplate(user: SessionUser, id: string): Promise<CampaignTemplate[]> {
  assertWrite(user);
  const all = await readJson<CampaignTemplate>(user.orgId, "templates");
  const next = all.filter((t) => t.id !== id);
  if (next.length === all.length) throw notFound("Template not found.");
  await writeJson(user.orgId, "templates", next);
  await audit({
    orgId: user.orgId, actor: user, action: "campaign.template.delete",
    entityType: "campaign_template", entityId: id,
  });
  return next;
}

// ── personalization ──────────────────────────────────────────────────────────

interface RenderCtx {
  firstName: string;
  lastName: string;
  church: string;
  unsubscribe: string;
  origin?: string;
  click?: (url: string) => string;
  openPixel?: string;
}

export function renderContent(
  text: string,
  ctx: RenderCtx,
): string {
  let out = String(text ?? "")
    .replaceAll("{{firstName}}", ctx.firstName)
    .replaceAll("{{lastName}}", ctx.lastName)
    .replaceAll("{{fullName}}", `${ctx.firstName} ${ctx.lastName}`.trim())
    .replaceAll("{{church}}", ctx.church)
    .replaceAll("{{unsubscribe}}", ctx.unsubscribe);

  // Tracked links: every absolute URL is replaced exactly once, whether it
  // appears in an href attribute or in a plain-text body. Placeholders avoid
  // re-wrapping the tracking URL we just generated.
  if (ctx.click) {
    const tracked = new Map<string, string>();
    let n = 0;
    out = out.replace(/https?:\/\/[^\s<"]+/g, (url) => {
      const key = `__CHMS_LINK_${n++}__`;
      tracked.set(key, ctx.click!(url));
      return key;
    });
    for (const [key, url] of tracked) out = out.replaceAll(key, url);
  }
  if (ctx.openPixel && /<html|<\/body|<\/html/i.test(out)) {
    out = out.replace(/<\/body/i, `${ctx.openPixel}</body`);
  }
  return out;
}

function htmlFromText(text: string, ctx: RenderCtx): string {
  // Escape the author's text FIRST, then render tokens/tracking into the
  // escaped string so generated URLs and pixels are never double-escaped.
  const escaped = String(text ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/\n/g, "<br>");
  const rendered = renderContent(escaped, ctx);
  return `<div style="font-family:Inter,system-ui,sans-serif;font-size:15px;line-height:1.6;color:#14161c">${rendered}</div>`;
}

export async function previewCampaign(
  user: SessionUser,
  input: { templateId?: string; bodyText?: string; subject?: string; personId?: string },
) {
  const templates = await listTemplates(user);
  const template = templates.find((t) => t.id === input.templateId) ?? (input.templateId ? undefined : templates[0]);
  const bodyText = String(input.bodyText || template?.bodyText || "");
  const subject = String(input.subject || template?.subject || "");
  if (!bodyText.trim()) throw badRequest("Choose a template or write some content.");
  const person = await db.person.findFirst({
    where: { id: input.personId ?? "", orgId: user.orgId },
    orderBy: { createdAt: "desc" },
  });
  const sample: RenderCtx = {
    firstName: person?.firstName || "Ada",
    lastName: person?.lastName || "Okonkwo",
    church: user.orgName,
    unsubscribe: "#unsubscribe-link",
  };
  return {
    person: person ? `${person.firstName} ${person.lastName}` : "Sample recipient (Ada Okonkwo)",
    subject: renderContent(subject, sample),
    text: renderContent(bodyText, sample),
  };
}

// ── send ─────────────────────────────────────────────────────────────────────

export async function sendCampaign(
  user: SessionUser,
  input: { templateId?: string; channel?: string; segment?: Segment; origin?: string },
  meta: { ip?: string; userAgent?: string },
) {
  const channel = input.channel === "sms" ? "sms" : "email";
  if (!canSendChannel(user, channel)) {
    throw forbidden(`Sending ${channel.toUpperCase()} requires the "${channel === "email" ? "comms.email.send" : "comms.sms.send"}" permission.`);
  }
  const templates = await listTemplates(user);
  const template = templates.find((t) => t.id === input.templateId);
  if (!template) throw notFound("Template not found.");
  const segment = input.segment ?? {};
  const audience = (await resolveAudience(user.orgId, channel, segment)).slice(0, SEND_CAP);
  if (!audience.length) throw badRequest("No consenting, contactable people match this audience.");

  const message = await db.message.create({
    data: {
      orgId: user.orgId,
      channel,
      subject: template.subject,
      bodyText: template.bodyText,
      fromName: user.orgName,
      audience: JSON.stringify({ segment, resolvedCount: audience.length, kind: "campaign" }),
      templateKey: `campaign:${template.id}`,
      status: "draft",
      createdByName: user.name,
    },
  });
  await db.messageRecipient.createMany({
    data: audience.map((p) => ({
      orgId: user.orgId,
      messageId: message.id,
      personId: p.id,
      address: channel === "sms" ? p.phone ?? "" : p.email ?? "",
      status: "queued",
      channel,
    })),
  });

  const origin = input.origin?.replace(/\/$/, "") || "";
  const real = audience.length > 0 && await (channel === "email" ? emailActive : smsActive)(user.orgId);
  const counts: Record<string, number> = { delivered: 0, sent: 0, bounced: 0, failed: 0 };
  const peopleById = new Map(audience.map((p) => [p.id, p]));
  const recipients = await db.messageRecipient.findMany({ where: { messageId: message.id } });

  for (const r of recipients) {
    const person = peopleById.get(r.personId);
    if (!person) continue;
    const ctx: RenderCtx = {
      firstName: person.firstName,
      lastName: person.lastName,
      church: user.orgName,
      unsubscribe: origin ? `${origin}/api/v1/u/${createCampaignToken({ t: "unsubscribe", orgId: user.orgId, messageId: message.id, recipientId: r.id, channel, category: template.category })}` : "#",
      origin,
    };
    if (origin) {
      ctx.click = (url) => `${origin}/api/v1/t/${createCampaignToken({ t: "click", orgId: user.orgId, messageId: message.id, recipientId: r.id, url })}`;
      ctx.openPixel = `<img src="${origin}/api/v1/o/${createCampaignToken({ t: "open", orgId: user.orgId, messageId: message.id, recipientId: r.id })}" width="1" height="1" alt="" style="display:none" />`;
    }

    let status = "delivered";
    if (real) {
      const renderedSubject = renderContent(template.subject, ctx);
      const result = channel === "email"
        ? await deliverEmail(user.orgId, r.address, renderedSubject, renderContent(template.bodyText, ctx), htmlFromText(template.bodyText, ctx))
        : await deliverSms(user.orgId, r.address, renderContent(template.bodyText, ctx));
      status = result.ok ? "delivered" : "failed";
    } else if (channel === "email") {
      // Simulation mirrors the existing Comms fallback; opens/clicks stay at 0.
      const roll = Math.random();
      status = roll < 0.92 ? "delivered" : roll < 0.96 ? "sent" : roll < 0.98 ? "bounced" : "failed";
    } else {
      status = Math.random() < 0.97 ? "delivered" : "failed";
    }
    counts[status] = (counts[status] ?? 0) + 1;
    await db.messageRecipient.update({
      where: { id: r.id },
      data: {
        status,
        sentAt: new Date(),
        deliveredAt: status === "delivered" ? new Date() : null,
        costCents: channel === "sms" ? 1 : 0,
      },
    });
  }

  await db.message.update({ where: { id: message.id }, data: { status: "sent", sentAt: new Date() } });
  await audit({
    orgId: user.orgId, actor: user, action: "campaign.send", entityType: "message", entityId: message.id,
    after: { templateId: template.id, channel, recipients: audience.length, realDelivery: real },
    ip: meta.ip, userAgent: meta.userAgent,
  });
  return { messageId: message.id, templateName: template.name, channel, recipients: audience.length, ...counts, realDelivery: real };
}

// ── analytics & public tracking ──────────────────────────────────────────────

export async function campaignStats(user: SessionUser) {
  const messages = await db.message.findMany({
    where: { orgId: user.orgId, templateKey: { startsWith: "campaign:" }, deletedAt: null },
    orderBy: { createdAt: "desc" },
    take: 25,
  });
  if (!messages.length) return [];
  const ids = messages.map((m) => m.id);
  const grouped = await db.messageRecipient.groupBy({
    by: ["messageId", "status"],
    where: { orgId: user.orgId, messageId: { in: ids } },
    _count: true,
  });
  const events = await readJson<CampaignEvent>(user.orgId, "events");
  const templates = await listTemplates(user);

  return messages.map((m) => {
    const rows = grouped.filter((g) => g.messageId === m.id);
    const ev = events.filter((e) => e.messageId === m.id);
    const byStatus = (s: string) => rows.filter((r) => r.status === s).reduce((a, r) => a + r._count, 0);
    const total = rows.reduce((a, r) => a + r._count, 0);
    const name = templates.find((t) => m.templateKey === `campaign:${t.id}`)?.name ?? "Deleted template";
    return {
      id: m.id,
      name,
      channel: m.channel,
      subject: m.subject,
      sentAt: m.sentAt?.toISOString() ?? null,
      total,
      delivered: byStatus("delivered") + byStatus("sent"),
      bounced: byStatus("bounced"),
      failed: byStatus("failed"),
      opened: new Set(ev.filter((e) => e.type === "open").map((e) => e.recipientId)).size,
      clicked: new Set(ev.filter((e) => e.type === "click").map((e) => e.recipientId)).size,
      unsubscribed: new Set(ev.filter((e) => e.type === "unsubscribe").map((e) => e.recipientId)).size,
    };
  });
}

async function recordEvent(orgId: string, event: Omit<CampaignEvent, "id" | "at">): Promise<void> {
  const events = await readJson<CampaignEvent>(orgId, "events");
  events.push({ ...event, id: `ev_${randomUUID()}`, at: new Date().toISOString() });
  await writeJson(orgId, "events", events.slice(-EVENT_CAP));
}

export async function recordClick(token: string): Promise<{ url: string; orgId: string }> {
  const p = verifyToken(token);
  if (p.t !== "click") throw badRequest("Invalid tracking link.");
  await recordEvent(p.orgId, { messageId: p.messageId, recipientId: p.recipientId, type: "click", url: p.url });
  return { url: p.url, orgId: p.orgId };
}

export async function recordOpen(token: string): Promise<void> {
  const p = verifyToken(token);
  if (p.t !== "open") throw badRequest("Invalid tracking link.");
  await recordEvent(p.orgId, { messageId: p.messageId, recipientId: p.recipientId, type: "open" });
}

export async function applyUnsubscribe(token: string) {
  const p = verifyToken(token);
  if (p.t !== "unsubscribe") throw badRequest("Invalid unsubscribe link.");
  const recipient = await db.messageRecipient.findUnique({
    where: { id: p.recipientId },
    select: { personId: true },
  });
  await db.communicationPreference.updateMany({
    where: {
      orgId: p.orgId,
      personId: recipient?.personId ?? "",
      channel: p.channel,
      category: p.category,
    },
    data: { optedIn: false, source: "campaign_unsubscribe" },
  });
  await recordEvent(p.orgId, { messageId: p.messageId, recipientId: p.recipientId, type: "unsubscribe" });
  const org = await db.organization.findUnique({ where: { id: p.orgId }, select: { name: true } });
  return { churchName: org?.name ?? "the church", channel: p.channel };
}
