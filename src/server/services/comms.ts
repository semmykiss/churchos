import { db } from "@/server/db";
import { audit, j } from "@/server/audit";
import { badRequest, forbidden, notFound } from "@/server/http";
import { can, canSendChannel, CHANNEL_SEND_PERMISSION, type SessionUser } from "@/server/permissions";
import { deliverEmail, deliverSms, emailActive, smsActive } from "@/server/services/integrations";
import { buildViewerScope, serializePersonCore } from "@/server/services/people-serializer";
import { canEditPerson } from "@/server/services/people";
import { activeAccountFor, sendOutbound } from "@/server/services/whatsapp/provider";
import { creditBalance, smsSegments, spendCredits, ensureSeedCredits } from "@/server/services/sms-credits";

/**
 * Communications service (backend only — no HTTP, no React).
 * Business rules honored:
 *  • audience resolution = people in org, not deleted/archived/deceased,
 *    not do_not_contact, opted-in per (channel, consent category), with
 *    optional stage/group/tag narrowing; deduped by personId
 *  • when the org has an active integration (Admin → Integrations), sending
 *    goes out through the REAL provider (SMTP / Termii / Twilio / custom) and
 *    per-recipient errors are recorded; otherwise a local simulation runs
 *  • SMS quiet hours (21:00–08:00 UTC) are allowed but flagged in the response
 *  • consent ledger: newest state wins
 *  • channel "cascade": per-recipient WhatsApp → SMS → Email walk honouring
 *    each member's preferredChannel, per-channel consent and SMS credits —
 *    the full attempt trail is stored on the recipient row
 */

export type CascadeChannel = "whatsapp" | "sms" | "email";
const CASCADE_ORDER: CascadeChannel[] = ["whatsapp", "sms", "email"];

export interface Segment {
  stage?: string[];
  groupIds?: string[];
  tagIds?: string[];
  consentCategory?: string;
  /** Explicit selection (People CRM bulk bar). Intersected with every other
   *  narrowing; consent + do-not-contact STILL apply per person. Capped. */
  personIds?: string[];
}

/** Upper bound for an explicit id selection — a broadcast, not an export. */
const PERSON_IDS_CAP = 2000;

function isDoNotContact(person: { custom: string | null }): boolean {
  const custom = j<{ do_not_contact?: boolean }>(person.custom, {});
  return custom.do_not_contact === true;
}

/** Resolve an audience segment to distinct, contactable, consenting people. */
export async function resolveAudience(orgId: string, channel: string, segment: Segment) {
  const category = segment.consentCategory || "operational";

  // consent first (cheap) — only people with an opted-in preference row qualify
  const prefs = await db.communicationPreference.findMany({
    where: { orgId, channel, category, optedIn: true },
    select: { personId: true },
  });
  const optedIn = new Set(prefs.map((p) => p.personId));
  if (!optedIn.size) return [];

  // optional narrowing by group membership
  let ids: Set<string> | null = null;
  if (segment.groupIds?.length) {
    const members = await db.groupMember.findMany({
      where: { orgId, groupId: { in: segment.groupIds }, status: "active" },
      select: { personId: true },
    });
    ids = new Set(members.map((m) => m.personId));
    if (!ids.size) return [];
  }
  // optional narrowing by tag
  if (segment.tagIds?.length) {
    const tagged = await db.personTag.findMany({ where: { tagId: { in: segment.tagIds } }, select: { personId: true } });
    const tagSet = new Set(tagged.map((t) => t.personId));
    ids = ids ? new Set([...ids].filter((id) => tagSet.has(id))) : tagSet;
    if (!ids.size) return [];
  }
  // optional narrowing by explicit selection (People CRM bulk bar)
  if (segment.personIds?.length) {
    const idSet = new Set(segment.personIds.slice(0, PERSON_IDS_CAP));
    ids = ids ? new Set([...ids].filter((id) => idSet.has(id))) : idSet;
    if (!ids.size) return [];
  }

  const people = await db.person.findMany({
    where: {
      orgId,
      deletedAt: null,
      status: { notIn: ["archived", "deceased"] },
      ...(segment.stage?.length ? { lifecycleStage: { in: segment.stage } } : {}),
      ...(ids ? { id: { in: [...ids] } } : {}),
    },
    orderBy: [{ lastName: "asc" }, { firstName: "asc" }],
  });

  // consent + do-not-contact + addressability + dedupe by personId
  const seen = new Set<string>();
  return people.filter((p) => {
    if (seen.has(p.id)) return false;
    seen.add(p.id);
    return optedIn.has(p.id) && !isDoNotContact(p) && (channel === "sms" ? !!p.phone : !!p.email);
  });
}

function messageAddress(p: { email: string | null; phone: string | null }, channel: string): string {
  return channel === "sms" ? p.phone ?? "" : p.email ?? "";
}

/* ───────────────────────────── cascade ───────────────────────────── */

export interface CascadeCandidate {
  channel: CascadeChannel;
  address: string; // E.164 / phone / email
}

export interface CascadePerson {
  person: {
    id: string;
    firstName: string;
    lastName: string;
    email: string | null;
    phone: string | null;
    phoneE164: string | null;
    whatsappE164: string | null;
    preferredChannel: string | null;
    custom: string | null;
  };
  candidates: CascadeCandidate[];
}

/**
 * Cascade audience: everyone reachable on AT LEAST ONE channel (union, not
 * intersection), each with their ordered candidate list — the member's
 * preferredChannel first (when consented + addressable), then WhatsApp →
 * SMS → Email. Consent is per channel: WhatsApp needs an opted-in
 * WhatsAppContact; SMS/Email need an opted-in CommunicationPreference.
 */
async function resolveCascadeAudience(orgId: string, segment: Segment): Promise<CascadePerson[]> {
  const category = segment.consentCategory || "operational";

  // same base narrowing as resolveAudience, but consent is evaluated per channel below
  let ids: Set<string> | null = null;
  if (segment.groupIds?.length) {
    const members = await db.groupMember.findMany({
      where: { orgId, groupId: { in: segment.groupIds }, status: "active" },
      select: { personId: true },
    });
    ids = new Set(members.map((m) => m.personId));
    if (!ids.size) return [];
  }
  if (segment.tagIds?.length) {
    const tagged = await db.personTag.findMany({ where: { tagId: { in: segment.tagIds } }, select: { personId: true } });
    const tagSet = new Set(tagged.map((t) => t.personId));
    ids = ids ? new Set([...ids].filter((id) => tagSet.has(id))) : tagSet;
    if (!ids.size) return [];
  }
  if (segment.personIds?.length) {
    const idSet = new Set(segment.personIds.slice(0, PERSON_IDS_CAP));
    ids = ids ? new Set([...ids].filter((id) => idSet.has(id))) : idSet;
    if (!ids.size) return [];
  }

  const people = await db.person.findMany({
    where: {
      orgId,
      deletedAt: null,
      status: { notIn: ["archived", "deceased"] },
      ...(segment.stage?.length ? { lifecycleStage: { in: segment.stage } } : {}),
      ...(ids ? { id: { in: [...ids] } } : {}),
    },
    orderBy: [{ lastName: "asc" }, { firstName: "asc" }],
  });
  if (!people.length) return [];
  const personIds = people.map((p) => p.id);

  const [prefs, waContacts] = await Promise.all([
    db.communicationPreference.findMany({
      where: { orgId, category, optedIn: true, personId: { in: personIds } },
      select: { personId: true, channel: true },
    }),
    db.whatsAppContact.findMany({
      where: { orgId, optedIn: true, personId: { in: personIds } },
      select: { personId: true, phoneNumber: true },
    }),
  ]);
  const consented = new Set(prefs.map((p) => `${p.personId}:${p.channel}`));
  const waByPerson = new Map(waContacts.map((c) => [c.personId, c.phoneNumber]));

  const out: CascadePerson[] = [];
  for (const person of people) {
    if (isDoNotContact(person)) continue;
    const candidates: CascadeCandidate[] = [];
    const pushCandidate = (channel: CascadeChannel) => {
      if (candidates.some((c) => c.channel === channel)) return;
      if (channel === "whatsapp") {
        const to = waByPerson.get(person.id);
        if (to) candidates.push({ channel, address: to });
      } else if (channel === "sms") {
        if (!consented.has(`${person.id}:sms`)) return;
        const to = person.phoneE164 || person.phone;
        if (to) candidates.push({ channel, address: to });
      } else {
        if (!consented.has(`${person.id}:email`)) return;
        if (person.email) candidates.push({ channel, address: person.email });
      }
    };
    // member preference first, then the default cascade order
    const preferred = person.preferredChannel as CascadeChannel | null;
    if (preferred && CASCADE_ORDER.includes(preferred)) pushCandidate(preferred);
    for (const ch of CASCADE_ORDER) pushCandidate(ch);
    if (candidates.length) out.push({ person, candidates });
  }
  return out;
}

/** Staff can create a cascade if they may send on at least one of its channels. */
function canSendCascade(user: SessionUser): boolean {
  return CASCADE_ORDER.some((ch) => canSendChannel(user, ch));
}

async function messageStats(orgId: string, messageIds: string[]) {
  const agg = messageIds.length
    ? await db.messageRecipient.groupBy({
        by: ["messageId", "status"],
        where: { orgId, messageId: { in: messageIds } },
        _count: true,
        _sum: { costCents: true },
      })
    : [];
  const stats: Record<string, { total: number; delivered: number; bounced: number; failed: number; costCents: number }> = {};
  for (const row of agg as any[]) {
    stats[row.messageId] ??= { total: 0, delivered: 0, bounced: 0, failed: 0, costCents: 0 };
    const s = stats[row.messageId];
    s.total += row._count;
    if (row.status === "delivered") s.delivered += row._count;
    if (row.status === "bounced") s.bounced += row._count;
    if (row.status === "failed") s.failed += row._count;
    s.costCents += row._sum.costCents ?? 0;
  }
  // per-channel breakdown (cascade sends stamp the channel each recipient ended up on)
  const chanAgg = messageIds.length
    ? await db.messageRecipient.groupBy({
        by: ["messageId", "channel", "status"],
        where: { orgId, messageId: { in: messageIds }, channel: { not: null } },
        _count: true,
      })
    : [];
  for (const row of chanAgg as any[]) {
    const s = stats[row.messageId];
    if (!s) continue;
    (s as any).byChannel ??= {};
    const c = (s as any).byChannel[row.channel] ??= { total: 0, delivered: 0, failed: 0 };
    c.total += row._count;
    if (row.status === "delivered" || row.status === "sent" || row.status === "read") c.delivered += row._count;
    if (row.status === "failed") c.failed += row._count;
  }
  return stats;
}

function toMessageDTO(m: any, stats: { total: number; delivered: number; bounced: number; failed: number; costCents: number }) {
  return {
    id: m.id,
    channel: m.channel,
    subject: m.subject,
    bodyText: m.bodyText,
    status: m.status,
    audience: j(m.audience, {}),
    scheduledAt: m.scheduledAt,
    sentAt: m.sentAt,
    recipientCount: stats?.total ?? 0,
    deliveredCount: stats?.delivered ?? 0,
    bouncedCount: stats?.bounced ?? 0,
    failedCount: stats?.failed ?? 0,
    byChannel: (stats as any)?.byChannel ?? undefined,
    createdByName: m.createdByName,
    ...(m.channel !== "email" ? { costCents: stats?.costCents ?? 0 } : {}),
  };
}

export async function listMessages(user: SessionUser) {
  const messages = await db.message.findMany({
    where: { orgId: user.orgId, deletedAt: null },
    orderBy: { createdAt: "desc" },
    take: 60,
  });
  const stats = await messageStats(user.orgId, messages.map((m) => m.id));
  return { items: messages.map((m) => toMessageDTO(m, stats[m.id])) };
}

export async function getMessage(user: SessionUser, id: string) {
  const message = await db.message.findFirst({ where: { id, orgId: user.orgId, deletedAt: null } });
  if (!message) throw notFound("Message not found.");
  const recipients = await db.messageRecipient.findMany({ where: { messageId: message.id }, orderBy: { id: "asc" } });
  const personIds = [...new Set(recipients.map((r) => r.personId))];
  const people = personIds.length ? await db.person.findMany({
    where: { id: { in: personIds }, orgId: user.orgId },
    include: { householdLinks: { where: { endedAt: null }, select: { householdId: true } } },
  }) : [];
  const viewer = await buildViewerScope(user);
  const pMap = new Map(people.map((p) => [p.id, {
    ...p,
    householdLinks: p.householdLinks.map((h) => ({ role: "member", household: { id: h.householdId, name: "" } })),
  }] as const));
  const stats = (await messageStats(user.orgId, [message.id]))[message.id] ?? { total: 0, delivered: 0, bounced: 0, failed: 0, costCents: 0 };
  return {
    message: toMessageDTO(message, stats),
    recipients: recipients.map((r) => {
      const p = pMap.get(r.personId);
      // Delivery addresses are contact data — staff/self/leader tiers only.
      const safe = p ? serializePersonCore(viewer, p) : null;
      const isEmail = String(r.channel ?? "").toLowerCase() === "email";
      const visible = isEmail ? safe?.email ?? null : safe?.phone ?? null;
      const privileged = !!safe && ["staff", "finance", "self", "parent", "leader"].includes(safe.viewerTier);
      return {
        personId: r.personId,
        name: p ? `${p.firstName} ${p.lastName}` : "Unknown",
        address: privileged ? r.address : visible,
        status: r.status,
        channel: r.channel,
        attempts: r.attempts ? j<any[]>(r.attempts, []) : undefined,
        sentAt: r.sentAt,
        error: r.errorCode,
        costCents: r.costCents,
      };
    }),
  };
}

export async function createMessage(user: SessionUser, input: any, meta: { ip?: string; userAgent?: string }) {
  const channel = input?.channel;
  if (!["email", "sms", "cascade"].includes(channel)) throw badRequest('channel must be "email", "sms" or "cascade".');
  // STRICT channel gating: SMS and Email each require their own permission;
  // a cascade needs at least one of its member channels.
  if (channel === "cascade") {
    if (!canSendCascade(user)) {
      throw forbidden("Sending a cascade requires at least one of comms.whatsapp.send / comms.sms.send / comms.email.send.");
    }
  } else if (!canSendChannel(user, channel)) {
    throw forbidden(`Sending ${channel.toUpperCase()} requires the "${CHANNEL_SEND_PERMISSION[channel]}" permission.`);
  }
  if (!input?.bodyText?.trim() && !input?.bodyHtml?.trim()) throw badRequest("bodyText (or bodyHtml) is required.");
  const segment: Segment = input.audience?.segment ?? {};

  // cascade: union audience with per-person ordered candidates
  let cascadePeople: CascadePerson[] | null = null;
  let recipients: any[] = [];
  if (channel === "cascade") {
    cascadePeople = await resolveCascadeAudience(user.orgId, segment);
    recipients = cascadePeople.map((cp) => ({
      id: cp.person.id,
      firstName: cp.person.firstName,
      lastName: cp.person.lastName,
      email: cp.person.email,
      phone: cp.person.phone,
    }));
  } else {
    recipients = await resolveAudience(user.orgId, channel, segment);
  }
  const audienceJson = JSON.stringify({
    segment,
    resolvedCount: recipients.length,
    ...(channel === "cascade"
      ? {
          kind: "cascade",
          byFirstChannel: countFirstChannels(cascadePeople!),
        }
      : {}),
  });
  const message = await db.message.create({
    data: {
      orgId: user.orgId,
      channel,
      subject: input.subject || null,
      bodyText: input.bodyText || null,
      bodyHtml: input.bodyHtml || null,
      fromName: input.fromName || user.orgName,
      audience: audienceJson,
      scheduledAt: input.scheduledAt ? new Date(input.scheduledAt) : null,
      status: input.scheduledAt ? "scheduled" : "draft",
      createdByName: user.name,
    },
  });
  if (recipients.length) {
    await db.messageRecipient.createMany({
      data:
        channel === "cascade"
          ? cascadePeople!.map((cp) => ({
              orgId: user.orgId,
              messageId: message.id,
              personId: cp.person.id,
              address: cp.candidates[0].address,
              channel: cp.candidates[0].channel, // planned first channel (send re-resolves)
              status: "queued",
            }))
          : recipients.map((p: any) => ({
              orgId: user.orgId,
              messageId: message.id,
              personId: p.id,
              address: messageAddress(p, channel),
              status: "queued",
            })),
    });
  }
  await audit({
    orgId: user.orgId, actor: user, action: "message.create", entityType: "message", entityId: message.id,
    after: { channel, recipients: recipients.length }, ip: meta.ip, userAgent: meta.userAgent,
  });
  // cost estimate: cascade/SMS bill credits (1 per segment); email is free
  const dto: any = toMessageDTO(message, { total: recipients.length, delivered: 0, bounced: 0, failed: 0, costCents: 0 });
  if (channel === "sms") dto.costCents = recipients.length * 1;
  if (channel === "cascade" && cascadePeople) {
    dto.creditsEstimate = estimateCascadeCredits(cascadePeople, message.bodyText ?? "");
    dto.byFirstChannel = countFirstChannels(cascadePeople);
  }
  return dto;
}

/** How many recipients START on each channel (planned route, for the composer preview). */
function countFirstChannels(people: CascadePerson[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const cp of people) {
    const first = cp.candidates[0]?.channel;
    if (first) counts[first] = (counts[first] ?? 0) + 1;
  }
  return counts;
}

/** Credits a cascade send would bill: segments × recipients whose cascade includes SMS. */
function estimateCascadeCredits(people: CascadePerson[], bodyText: string): number {
  const segments = Math.max(1, smsSegments(bodyText));
  return people.filter((cp) => cp.candidates.some((c) => c.channel === "sms")).length * segments;
}

export async function sendMessage(user: SessionUser, id: string, meta: { ip?: string; userAgent?: string }) {
  const message = await db.message.findFirst({ where: { id, orgId: user.orgId, deletedAt: null } });
  if (!message) throw notFound("Message not found.");
  if (message.status === "sent") throw badRequest("Message has already been sent.");
  if (message.channel === "cascade") {
    if (!canSendCascade(user)) {
      throw forbidden("Sending a cascade requires at least one of comms.whatsapp.send / comms.sms.send / comms.email.send.");
    }
  } else if (!canSendChannel(user, message.channel)) {
    throw forbidden(`Sending ${message.channel.toUpperCase()} requires the "${CHANNEL_SEND_PERMISSION[message.channel]}" permission.`);
  }

  if (message.channel === "cascade") return sendCascadeMessage(user, message, meta);

  const queued = await db.messageRecipient.findMany({ where: { messageId: message.id, status: "queued" } });

  // Real delivery when the org has an active integration for this channel;
  // otherwise a simulated one (92% delivered / 4% sent / 2% bounced / 2% failed).
  const realDelivery = queued.length > 0 && await (message.channel === "email" ? emailActive : smsActive)(user.orgId);

  const buckets: Record<string, string[]> = { delivered: [], sent: [], bounced: [], failed: [] };
  const errors = new Map<string, string>();
  if (realDelivery) {
    for (const r of queued) {
      const res = message.channel === "email"
        ? await deliverEmail(user.orgId, r.address, message.subject || "", message.bodyText || "", message.bodyHtml)
        : await deliverSms(user.orgId, r.address, message.bodyText || "");
      if (res.ok) {
        buckets.delivered.push(r.id);
      } else {
        buckets.failed.push(r.id);
        errors.set(r.id, (res.error ?? "provider_error").slice(0, 250));
      }
    }
  } else {
    for (const r of queued) {
      const roll = Math.random();
      const status = roll < 0.92 ? "delivered" : roll < 0.96 ? "sent" : roll < 0.98 ? "bounced" : "failed";
      buckets[status].push(r.id);
    }
  }
  const now = new Date();
  for (const [status, ids] of Object.entries(buckets)) {
    if (!ids.length) continue;
    await db.messageRecipient.updateMany({
      where: { id: { in: ids } },
      data: {
        status,
        sentAt: now,
        deliveredAt: status === "delivered" ? now : null,
        costCents: message.channel === "sms" ? 1 : 0,
        errorCode:
          status === "bounced" ? "551: mailbox unavailable"
          : status === "failed" ? (realDelivery ? (errors.get(ids[0]) ?? "provider_error") : "timeout")
          : null,
      },
    });
  }
  const updated = await db.message.update({ where: { id: message.id }, data: { status: "sent", sentAt: now } });
  await audit({
    orgId: user.orgId, actor: user, action: "message.send", entityType: "message", entityId: message.id,
    after: { recipients: queued.length, channel: message.channel }, ip: meta.ip, userAgent: meta.userAgent,
  });

  // quiet hours (UTC): 21:00–08:00 — sending is allowed but flagged
  const hour = now.getUTCHours();
  const warning =
    message.channel === "sms" && (hour >= 21 || hour < 8)
      ? "Quiet hours (21:00–08:00 UTC): SMS sent during quiet hours — consider scheduling."
      : undefined;
  const stats = (await messageStats(user.orgId, [message.id]))[message.id] ?? { total: queued.length, delivered: 0, bounced: 0, failed: 0, costCents: 0 };
  const dto: any = toMessageDTO(updated, stats);
  if (warning) dto.warning = warning;
  return dto;
}

/* ───────────────────────────── cascade send ───────────────────────────── */

const WINDOW_MS = 24 * 3600_000;

interface Attempt {
  channel: string;
  status: string; // sent | failed | skipped
  error?: string;
  at: string;
}

/**
 * The cascade walk, per recipient: candidates in order (preference first),
 * first channel that actually goes out wins. Skips are recorded, not silent:
 *  • whatsapp: no connected account / outside the 24h window / provider failure
 *  • sms: consent exists but the credit balance can't cover the segments
 * Every attempt lands in MessageRecipient.attempts for the delivery report.
 */
async function sendCascadeMessage(
  user: SessionUser,
  message: { id: string; orgId: string; subject: string | null; bodyText: string | null; bodyHtml: string | null },
  meta: { ip?: string; userAgent?: string },
) {
  const queued = await db.messageRecipient.findMany({ where: { messageId: message.id, status: "queued" } });
  if (!queued.length) throw badRequest("This message has no queued recipients.");

  const bodyText = message.bodyText ?? "";
  const segments = Math.max(1, smsSegments(bodyText));
  await ensureSeedCredits(message.orgId);

  // per-send shared state
  const account = await activeAccountFor(message.orgId).catch(() => null);
  const personIds = queued.map((r) => r.personId);
  const [people, waContacts, prefs] = await Promise.all([
    db.person.findMany({
      where: { id: { in: personIds }, orgId: message.orgId },
      select: {
        id: true, firstName: true, lastName: true, email: true, phone: true, phoneE164: true,
        preferredChannel: true, custom: true,
      },
    }),
    db.whatsAppContact.findMany({
      where: { orgId: message.orgId, personId: { in: personIds } },
      select: { personId: true, phoneNumber: true, optedIn: true, lastInboundAt: true },
    }),
    db.communicationPreference.findMany({
      where: { orgId: message.orgId, personId: { in: personIds } },
      select: { personId: true, channel: true, category: true, optedIn: true },
    }),
  ]);
  const personById = new Map(people.map((p) => [p.id, p]));
  const waByPerson = new Map(waContacts.map((c) => [c.personId, c]));
  const consentByPerson = new Map<string, Set<string>>();
  for (const p of prefs) {
    if (!p.optedIn) continue;
    (consentByPerson.get(p.personId) ?? consentByPerson.set(p.personId, new Set()).get(p.personId)!).add(p.channel);
  }

  const now = new Date();
  let creditsSpent = 0;

  for (const r of queued) {
    const person = personById.get(r.personId);
    const attempts: Attempt[] = [];
    let finalChannel: string | null = null;
    let finalStatus = "failed";
    let errorCode: string | null = null;
    let costCents = 0;
    let address = r.address;

    if (!person) {
      attempts.push({ channel: r.channel ?? "cascade", status: "failed", error: "person_not_found", at: now.toISOString() });
      await db.messageRecipient.update({
        where: { id: r.id },
        data: { status: "failed", attempts: JSON.stringify(attempts), errorCode: "person_not_found", sentAt: now },
      });
      continue;
    }

    // rebuild candidates fresh — consent/preference may have changed since create
    const candidates: CascadeCandidate[] = [];
    const pushCandidate = (channel: CascadeChannel) => {
      if (candidates.some((c) => c.channel === channel)) return;
      if (channel === "whatsapp") {
        const wa = waByPerson.get(person.id);
        if (wa?.optedIn) candidates.push({ channel, address: wa.phoneNumber });
      } else if (channel === "sms") {
        const to = person.phoneE164 || person.phone;
        if (consentByPerson.get(person.id)?.has("sms") && to) candidates.push({ channel, address: to });
      } else {
        if (consentByPerson.get(person.id)?.has("email") && person.email) candidates.push({ channel, address: person.email });
      }
    };
    const preferred = person.preferredChannel as CascadeChannel | null;
    if (preferred && CASCADE_ORDER.includes(preferred)) pushCandidate(preferred);
    for (const ch of CASCADE_ORDER) pushCandidate(ch);

    if (!candidates.length) {
      attempts.push({ channel: "cascade", status: "skipped", error: "no_consented_channel", at: now.toISOString() });
      await db.messageRecipient.update({
        where: { id: r.id },
        data: { status: "opted_out", attempts: JSON.stringify(attempts), errorCode: "no_consented_channel", sentAt: now },
      });
      continue;
    }

    for (const candidate of candidates) {
      if (candidate.channel === "whatsapp") {
        const wa = waByPerson.get(person.id)!;
        const inWindow = !!wa.lastInboundAt && now.getTime() - wa.lastInboundAt.getTime() < WINDOW_MS;
        if (!account) {
          attempts.push({ channel: "whatsapp", status: "skipped", error: "no_connected_account", at: now.toISOString() });
          continue;
        }
        if (!inWindow) {
          attempts.push({ channel: "whatsapp", status: "skipped", error: "outside_24h_window", at: now.toISOString() });
          continue;
        }
        const res = await sendOutbound(account, { to: wa.phoneNumber, kind: "text", text: bodyText });
        attempts.push({ channel: "whatsapp", status: res.status, error: res.error, at: now.toISOString() });
        if (res.status === "sent") {
          await db.whatsAppMessage.create({
            data: {
              orgId: message.orgId,
              contactId: (await db.whatsAppContact.findFirst({ where: { orgId: message.orgId, phoneNumber: wa.phoneNumber }, select: { id: true } }))?.id ?? "",
              direction: "outbound",
              messageType: "text",
              content: bodyText,
              status: "sent",
              waMessageId: res.waMessageId,
              metaJson: JSON.stringify({ cascadeMessageId: message.id }),
            },
          }).catch(() => undefined);
          finalChannel = "whatsapp";
          finalStatus = "sent";
          address = wa.phoneNumber;
          break;
        }
      } else if (candidate.channel === "sms") {
        const balance = await creditBalance(message.orgId);
        if (balance < segments) {
          attempts.push({ channel: "sms", status: "skipped", error: "insufficient_credits", at: now.toISOString() });
          continue;
        }
        const realSms = await smsActive(message.orgId);
        if (realSms) {
          const res = await deliverSms(message.orgId, candidate.address, bodyText);
          if (res.ok) {
            await spendCredits(message.orgId, segments, { type: "message", id: message.id });
            creditsSpent += segments;
            attempts.push({ channel: "sms", status: "sent", at: now.toISOString() });
            finalChannel = "sms";
            finalStatus = "delivered";
            costCents = segments;
            address = candidate.address;
            break;
          }
          attempts.push({ channel: "sms", status: "failed", error: (res.error ?? "provider_error").slice(0, 200), at: now.toISOString() });
        } else {
          const roll = Math.random();
          const status = roll < 0.92 ? "delivered" : roll < 0.96 ? "sent" : roll < 0.98 ? "bounced" : "failed";
          await spendCredits(message.orgId, segments, { type: "message", id: message.id });
          creditsSpent += segments;
          attempts.push({ channel: "sms", status: status === "failed" ? "failed" : "sent", ...(status === "failed" ? { error: "timeout (simulated)" } : {}), at: now.toISOString() });
          finalChannel = "sms";
          finalStatus = status;
          costCents = segments;
          if (status === "bounced") errorCode = "simulated carrier rejection";
          if (status === "failed") errorCode = "timeout";
          address = candidate.address;
          break;
        }
      } else {
        const realEmail = await emailActive(message.orgId);
        if (realEmail) {
          const res = await deliverEmail(message.orgId, candidate.address, message.subject || "", bodyText, message.bodyHtml);
          attempts.push({ channel: "email", status: res.ok ? "sent" : "failed", error: res.error, at: now.toISOString() });
          if (res.ok) {
            finalChannel = "email";
            finalStatus = "delivered";
            address = candidate.address;
            break;
          }
        } else {
          const roll = Math.random();
          const status = roll < 0.92 ? "delivered" : roll < 0.96 ? "sent" : roll < 0.98 ? "bounced" : "failed";
          attempts.push({ channel: "email", status: status === "failed" || status === "bounced" ? "failed" : "sent", ...(status === "bounced" ? { error: "551: mailbox unavailable (simulated)" } : status === "failed" ? { error: "timeout (simulated)" } : {}), at: now.toISOString() });
          finalChannel = "email";
          finalStatus = status;
          if (status === "bounced") errorCode = "551: mailbox unavailable";
          if (status === "failed") errorCode = "timeout";
          address = candidate.address;
          break;
        }
      }
    }

    await db.messageRecipient.update({
      where: { id: r.id },
      data: {
        status: finalStatus,
        channel: finalChannel,
        attempts: JSON.stringify(attempts),
        address,
        sentAt: now,
        deliveredAt: finalStatus === "delivered" ? now : null,
        costCents,
        errorCode,
      },
    });
  }

  const updated = await db.message.update({ where: { id: message.id }, data: { status: "sent", sentAt: now } });
  await audit({
    orgId: user.orgId, actor: user, action: "message.send", entityType: "message", entityId: message.id,
    after: { recipients: queued.length, channel: "cascade", creditsSpent }, ip: meta.ip, userAgent: meta.userAgent,
  });
  const stats = (await messageStats(user.orgId, [message.id]))[message.id] ?? { total: queued.length, delivered: 0, bounced: 0, failed: 0, costCents: 0 };
  const dto: any = toMessageDTO(updated, stats);
  dto.creditsSpent = creditsSpent;
  return dto;
}

export async function cancelMessage(user: SessionUser, id: string, meta: { ip?: string; userAgent?: string }) {
  const message = await db.message.findFirst({ where: { id, orgId: user.orgId, deletedAt: null } });
  if (!message) throw notFound("Message not found.");
  if (message.status === "sent") throw badRequest("A sent message cannot be canceled.");
  if (message.channel === "cascade") {
    if (!canSendCascade(user)) throw forbidden("Managing a cascade requires a send permission on at least one of its channels.");
  } else if (!canSendChannel(user, message.channel)) {
    throw forbidden(`Managing ${message.channel.toUpperCase()} sends requires the "${CHANNEL_SEND_PERMISSION[message.channel]}" permission.`);
  }
  await db.message.update({ where: { id: message.id }, data: { deletedAt: new Date() } });
  await audit({
    orgId: user.orgId, actor: user, action: "message.cancel", entityType: "message", entityId: message.id,
    after: { canceled: true }, ip: meta.ip, userAgent: meta.userAgent,
  });
  return { ok: true };
}

export async function previewSegment(user: SessionUser, q: { stage?: string; groupIds?: string; tagIds?: string; consentCategory?: string; channel?: string }) {
  const segment: Segment = {
    stage: q.stage ? q.stage.split(",").map((s) => s.trim()).filter(Boolean) : undefined,
    groupIds: q.groupIds ? q.groupIds.split(",").map((s) => s.trim()).filter(Boolean) : undefined,
    tagIds: q.tagIds ? q.tagIds.split(",").map((s) => s.trim()).filter(Boolean) : undefined,
    consentCategory: q.consentCategory || undefined,
  };
  if (q.channel === "cascade") {
    const cascadePeople = await resolveCascadeAudience(user.orgId, segment);
    return {
      count: cascadePeople.length,
      sample: cascadePeople.slice(0, 5).map((cp) => ({ name: `${cp.person.firstName} ${cp.person.lastName}`, firstChannel: cp.candidates[0]?.channel })),
      byFirstChannel: countFirstChannels(cascadePeople),
      // recipients whose cascade includes an SMS leg — × segments = credits estimate
      smsEligible: cascadePeople.filter((cp) => cp.candidates.some((c) => c.channel === "sms")).length,
    };
  }
  const people = await resolveAudience(user.orgId, q.channel || "email", segment);
  return {
    count: people.length,
    sample: people.slice(0, 5).map((p) => ({ name: `${p.firstName} ${p.lastName}` })),
  };
}

/**
 * Audience preview for an EXPLICIT selection (People CRM bulk bar) — how many
 * of the picked people are actually contactable on the chosen route after
 * consent / do-not-contact / addressability filtering. POST body because an
 * id list does not fit a query string.
 */
export async function previewSelection(user: SessionUser, body: { personIds?: unknown; channel?: string }) {
  const personIds = Array.isArray(body?.personIds)
    ? (body.personIds as unknown[]).filter((v): v is string => typeof v === "string").slice(0, PERSON_IDS_CAP)
    : [];
  if (!personIds.length) throw badRequest("personIds is required.");
  const channel = body.channel || "cascade";
  if (!["email", "sms", "cascade"].includes(channel)) throw badRequest('channel must be "email", "sms" or "cascade".');
  const segment: Segment = { personIds };
  if (channel === "cascade") {
    const cascadePeople = await resolveCascadeAudience(user.orgId, segment);
    return {
      channel,
      selected: personIds.length,
      count: cascadePeople.length,
      sample: cascadePeople.slice(0, 5).map((cp) => ({ name: `${cp.person.firstName} ${cp.person.lastName}`, firstChannel: cp.candidates[0]?.channel })),
      byFirstChannel: countFirstChannels(cascadePeople),
      smsEligible: cascadePeople.filter((cp) => cp.candidates.some((c) => c.channel === "sms")).length,
      creditsEstimate: estimateCascadeCredits(cascadePeople, "x"),
    };
  }
  const people = await resolveAudience(user.orgId, channel, segment);
  return {
    channel,
    selected: personIds.length,
    count: people.length,
    sample: people.slice(0, 5).map((p) => ({ name: `${p.firstName} ${p.lastName}` })),
    ...(channel === "sms" ? { creditsEstimate: people.length } : {}),
  };
}

// ── consent ledger ───────────────────────────────────────────────────────────

export async function listConsent(user: SessionUser, search?: string) {
  const where: any = { orgId: user.orgId, deletedAt: null, status: { notIn: ["archived", "deceased"] } };
  if (search?.trim()) {
    const s = search.trim();
    where.OR = [{ firstName: { contains: s } }, { lastName: { contains: s } }, { email: { contains: s } }];
  }
  const people = await db.person.findMany({
    where,
    orderBy: [{ lastName: "asc" }, { firstName: "asc" }],
    take: 50,
    select: {
      id: true, firstName: true, lastName: true, preferredName: true,
      email: true, phone: true, birthdate: true, gender: true,
      status: true, lifecycleStage: true, membershipStatus: true,
      photoUrl: true, firstVisitAt: true, lastActivityAt: true,
      directoryPrivacy: true,
      householdLinks: { where: { endedAt: null }, select: { householdId: true } },
    },
  });
  const viewer = await buildViewerScope(user);
  const prefs = people.length
    ? await db.communicationPreference.findMany({ where: { orgId: user.orgId, personId: { in: people.map((p) => p.id) } } })
    : [];
  const byPerson = new Map<string, any[]>();
  for (const pref of prefs) {
    byPerson.set(pref.personId, [...(byPerson.get(pref.personId) ?? []), pref]);
  }
  return {
    items: people.map((p) => {
      const safe = serializePersonCore(viewer, {
        ...p,
        householdLinks: p.householdLinks.map((h) => ({ role: "member", household: { id: h.householdId, name: "" } })),
      });
      return {
        personId: p.id,
        name: `${p.firstName} ${p.lastName}`,
        email: safe.email,
        // Consent status is operational metadata; the phone number is contact
        // data and follows the same directory privacy as the People module.
        phone: safe.phone,
        prefs: (byPerson.get(p.id) ?? []).map((pref) => ({
          channel: pref.channel,
          category: pref.category,
          optedIn: pref.optedIn,
          source: pref.source,
          updatedAt: pref.updatedAt,
        })),
      };
    }),
  };
}

export async function updateConsent(user: SessionUser, input: any, meta: { ip?: string; userAgent?: string }) {
  const { personId, channel, category, optedIn } = input ?? {};
  if (!personId || !channel || typeof optedIn !== "boolean") {
    throw badRequest("personId, channel and optedIn are required.");
  }
  const person = await db.person.findFirst({ where: { id: personId, orgId: user.orgId, deletedAt: null } });
  if (!person) throw notFound("Person not found.");
  // Consent is personal data. Only staff senders or someone with scoped edit
  // rights over that person may change it — a comms reader cannot rewrite it.
  if (!can(user, "comms.send") && !(await canEditPerson(user, personId))) {
    throw forbidden("You cannot change communication consent for this person.");
  }
  await db.communicationPreference.upsert({
    where: { personId_channel_category: { personId, channel, category: category || "operational" } },
    create: {
      orgId: user.orgId, personId, channel,
      category: category || "operational", optedIn,
      source: input.source || "staff_update",
    },
    update: { optedIn, source: input.source || "staff_update" }, // append semantics: newest state wins
  });
  await audit({
    orgId: user.orgId, actor: user, action: "consent.update", entityType: "person", entityId: personId,
    after: { channel, category: category || "operational", optedIn }, ip: meta.ip, userAgent: meta.userAgent,
  });
  return { ok: true };
}
