import { randomBytes } from "node:crypto";
import { db } from "@/server/db";
import { audit } from "@/server/audit";
import { badRequest, notFound, unauthorized } from "@/server/http";
import { can, type SessionUser } from "@/server/permissions";

/**
 * Calendar subscription service (backend only) — RFC 5545 iCalendar export of
 * the org's events so members can subscribe from Google/Apple/Outlook.
 *
 * Two surfaces:
 *  • A per-org SUBSCRIBABLE feed at /api/v1/calendar/feed.ics?token=<feedToken>
 *    — the token lives on Organization.settings (revocable by regenerate) and
 *    authenticates calendar clients that cannot log in (kiosk-token pattern).
 *  • A per-event .ics download for logged-in users ("Add to calendar").
 *
 * ICS is deliberately hand-rolled (no dependency): UTC times with Z suffix,
 * escaped text values, 75-octet line folding, CRLF endings.
 */

const FEED_TOKEN_KEY = "calendarFeedToken";
const FEED_WINDOW_PAST_DAYS = 60;
const FEED_WINDOW_FUTURE_DAYS = 400;
const FEED_MAX_EVENTS = 1000;

/* ───────────────────────────── iCalendar primitives ───────────────────────────── */

function icsEscape(text: string): string {
  return text
    .replace(/\\/g, "\\\\")
    .replace(/;/g, "\\;")
    .replace(/,/g, "\\,")
    .replace(/\r\n|\r|\n/g, "\\n");
}

/** RFC 5545 §3.1 — fold content lines longer than 75 octets (CRLF + single space). */
function icsFold(line: string): string {
  const bytes = Buffer.from(line, "utf8");
  if (bytes.length <= 75) return line;
  const parts: string[] = [];
  let start = 0;
  let budget = 75;
  while (start < bytes.length) {
    let end = Math.min(start + budget, bytes.length);
    // never split a multi-byte UTF-8 sequence
    while (end > start && end < bytes.length && (bytes[end] & 0xc0) === 0x80) end--;
    parts.push(bytes.subarray(start, end).toString("utf8"));
    start = end;
    budget = 74; // continuation lines carry a leading space
  }
  return parts.join("\r\n ");
}

function icsDateTime(date: Date): string {
  // 2026-11-05T20:12:47.123Z → 20261105T201247Z (UTC, RFC 5545 form)
  return date.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
}

function icsDateOnly(date: Date): string {
  return date.toISOString().slice(0, 10).replace(/-/g, "");
}

/** Truncated to whole minutes for stable DTEND fallbacks. */
function addMinutes(date: Date, minutes: number): Date {
  return new Date(date.getTime() + minutes * 60_000);
}

export interface IcsEvent {
  id: string;
  name: string;
  startsAt: Date;
  endsAt: Date;
  roomText?: string | null;
  kind?: string | null;
  status: string; // Event.status — scheduled | completed | cancelled
  description?: string | null; // member-facing registration note, if any
}

/** Build VEVENT lines for one event (ordered, pre-folded). */
function veventRows(ev: IcsEvent, now: Date): string[] {
  const dtEnd = ev.endsAt > ev.startsAt ? ev.endsAt : addMinutes(ev.startsAt, 90);
  const rows = [
    "BEGIN:VEVENT",
    `UID:${ev.id}@gracechms.local`,
    `DTSTAMP:${icsDateTime(now)}`,
    `DTSTART:${icsDateTime(ev.startsAt)}`,
    `DTEND:${icsDateTime(dtEnd)}`,
    `SUMMARY:${icsEscape(ev.name || "Church event")}`,
    `STATUS:${ev.status === "cancelled" ? "CANCELLED" : "CONFIRMED"}`,
    "TRANSP:OPAQUE",
  ];
  if (ev.roomText) rows.push(`LOCATION:${icsEscape(ev.roomText)}`);
  const descParts: string[] = [];
  if (ev.kind) descParts.push(ev.kind);
  if (ev.description) descParts.push(ev.description);
  if (ev.status === "cancelled") descParts.push("[CANCELLED]");
  if (descParts.length) rows.push(`DESCRIPTION:${icsEscape(descParts.join(" — "))}`);
  rows.push("END:VEVENT");
  return rows;
}

/** Assemble a VCALENDAR document from event rows. */
export function buildIcsCalendar(calName: string, events: IcsEvent[], now = new Date()): string {
  const rows: string[] = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Grace ChMS//Calendar 1.0//EN",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    `X-WR-CALNAME:${icsEscape(calName)}`,
    `X-PUBLISHED-TTL:PT6H`,
  ];
  for (const ev of events) rows.push(...veventRows(ev, now));
  rows.push("END:VCALENDAR");
  return rows.map(icsFold).join("\r\n") + "\r\n";
}

/* ───────────────────────────── feed token (org settings) ───────────────────────────── */

type OrgSettings = Record<string, unknown>;

function parseSettings(raw: string | null): OrgSettings {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

/** The org's feed token — generated lazily on first read so every org has one. */
async function ensureCalendarToken(orgId: string): Promise<string> {
  const org = await db.organization.findUnique({ where: { id: orgId }, select: { settings: true } });
  if (!org) throw notFound("Organization not found.");
  const settings = parseSettings(org.settings);
  const existing = settings[FEED_TOKEN_KEY];
  if (typeof existing === "string" && existing.length >= 20) return existing;
  const token = randomBytes(18).toString("hex");
  settings[FEED_TOKEN_KEY] = token;
  await db.organization.update({ where: { id: orgId }, data: { settings: JSON.stringify(settings) } });
  return token;
}

/** Invalidate the old URL (e.g. after it leaked) and mint a new token. */
export async function regenerateCalendarFeedToken(user: SessionUser): Promise<{ token: string }> {
  const org = await db.organization.findUnique({ where: { id: user.orgId }, select: { settings: true } });
  if (!org) throw notFound("Organization not found.");
  const settings = parseSettings(org.settings);
  const token = randomBytes(18).toString("hex");
  settings[FEED_TOKEN_KEY] = token;
  await db.organization.update({ where: { id: user.orgId }, data: { settings: JSON.stringify(settings) } });
  await audit({
    orgId: user.orgId,
    actor: { membershipId: user.membershipId, name: user.name },
    action: "calendar.feed.regenerate",
    entityType: "organization",
    entityId: user.orgId,
  });
  return { token };
}

/* ───────────────────────────── feed assembly ───────────────────────────── */

const FEED_SELECT = {
  id: true,
  orgId: true,
  name: true,
  kind: true,
  startsAt: true,
  endsAt: true,
  roomText: true,
  status: true,
  registrationNote: true,
} as const;

export interface CalendarFeedInfo {
  token: string;
  feedPath: string; // relative API path (frontend prefixes origin)
  eventCount: number;
}

/** Admin-facing info for the "Calendar feed" dialog. */
export async function getCalendarFeedInfo(user: SessionUser): Promise<CalendarFeedInfo> {
  const token = await ensureCalendarToken(user.orgId);
  const now = new Date();
  const eventCount = await db.event.count({
    where: {
      orgId: user.orgId,
      startsAt: {
        gte: new Date(now.getTime() - FEED_WINDOW_PAST_DAYS * 86_400_000),
        lte: new Date(now.getTime() + FEED_WINDOW_FUTURE_DAYS * 86_400_000),
      },
    },
  });
  return { token, feedPath: `calendar/feed.ics?token=${token}`, eventCount };
}

/** Resolve a feed token to its org (public — calendar clients carry no session). */
async function orgIdForFeedToken(token: string): Promise<string> {
  if (!token) throw unauthorized("Calendar feed token is required.");
  const org = await db.organization.findFirst({
    where: { settings: { contains: `"${token}"` }, status: "active", deletedAt: null },
    select: { id: true, settings: true, name: true },
  });
  if (!org) throw unauthorized("Calendar feed not found or revoked.");
  const settings = parseSettings(org.settings);
  if (settings[FEED_TOKEN_KEY] !== token) throw unauthorized("Calendar feed not found or revoked.");
  return org.id;
}

/** The full subscribable feed — authenticated by the org feed token in the URL. */
export async function buildOrgFeedByToken(token: string): Promise<{ ics: string; filename: string }> {
  const orgId = await orgIdForFeedToken(token);
  const org = await db.organization.findUnique({ where: { id: orgId }, select: { name: true, slug: true } });
  if (!org) throw unauthorized("Calendar feed not found or revoked.");
  const now = new Date();
  const events = await db.event.findMany({
    where: {
      orgId,
      startsAt: {
        gte: new Date(now.getTime() - FEED_WINDOW_PAST_DAYS * 86_400_000),
        lte: new Date(now.getTime() + FEED_WINDOW_FUTURE_DAYS * 86_400_000),
      },
    },
    select: FEED_SELECT,
    orderBy: { startsAt: "asc" },
    take: FEED_MAX_EVENTS,
  });
  const ics = buildIcsCalendar(
    `${org.name} — Events`,
    events.map((e) => ({ ...e, description: e.registrationNote ?? null })),
    now,
  );
  return { ics, filename: `${org.slug || "calendar"}.ics` };
}

/** Single-event .ics for logged-in users ("Add to calendar" button). */
export async function buildEventIcs(user: SessionUser, eventId: string): Promise<{ ics: string; filename: string }> {
  if (!eventId) throw badRequest("Event id is required.");
  const ev = await db.event.findFirst({
    where: { id: eventId, orgId: user.orgId },
    select: FEED_SELECT,
  });
  if (!ev) throw notFound("Event not found.");
  const org = await db.organization.findUnique({ where: { id: user.orgId }, select: { name: true } });
  const ics = buildIcsCalendar(`${org?.name ?? "Church"} — ${ev.name}`, [
    { ...ev, description: ev.registrationNote ?? null },
  ]);
  return { ics, filename: "event.ics" };
}

export interface CalendarItem {
  id: string;
  kind: "event" | "meeting" | "serving";
  title: string;
  start: string;
  end: string;
  subtitle: string | null;
  module: "events" | "meetings" | "volunteers";
  /** Assigned to / hosted by / invited as this viewer. */
  mine: boolean;
  status: string | null;
}

export async function calendarRange(user: SessionUser, from: Date, to: Date): Promise<CalendarItem[]> {
  const orgId = user.orgId;
  const items: CalendarItem[] = [];

  if (can(user, "events.view")) {
    const events = await db.event.findMany({
      where: { orgId, startsAt: { gte: from, lt: to }, status: { not: "cancelled" } },
      select: { id: true, name: true, startsAt: true, endsAt: true, kind: true, roomText: true, status: true },
      orderBy: { startsAt: "asc" },
      take: 500,
    });
    for (const e of events) {
      items.push({
        id: e.id,
        kind: "event",
        title: e.name,
        start: e.startsAt.toISOString(),
        end: e.endsAt.toISOString(),
        subtitle: [e.kind.replaceAll("_", " "), e.roomText].filter(Boolean).join(" · "),
        module: "events",
        mine: false,
        status: e.status,
      });
    }
  }

  if (can(user, "meetings.view")) {
    const meetings = await db.meeting.findMany({
      where: {
        orgId,
        scheduledAt: { gte: from, lt: to },
        status: { in: ["scheduled", "ongoing", "completed"] },
        OR: [
          { accessType: "church_wide" },
          { createdByMembershipId: user.membershipId },
          { participants: { some: { userId: user.userId } } },
        ],
      },
      include: { participants: { select: { userId: true, status: true } } },
      orderBy: { scheduledAt: "asc" },
      take: 300,
    });
    const myGroupIds = user.personId
      ? (await db.groupMember.findMany({
          where: { personId: user.personId, status: "active" },
          select: { groupId: true },
        })).map((g) => g.groupId)
      : [];
    for (const m of meetings) {
      const host = m.createdByMembershipId === user.membershipId;
      const invited = m.participants.some((p) => p.userId === user.userId);
      if (m.accessType !== "church_wide" && !host && !invited && !(m.groupId && myGroupIds.includes(m.groupId))) continue;
      const start = m.scheduledAt.getTime();
      items.push({
        id: m.id,
        kind: "meeting",
        title: m.title,
        start: m.scheduledAt.toISOString(),
        end: new Date(start + m.durationMins * 60_000).toISOString(),
        subtitle: host ? "You're the host" : invited ? "You're invited" : "Church meeting",
        module: "meetings",
        mine: host || invited,
        status: m.status,
      });
    }
  }

  // Staff coordinators see the whole rota; everyone else sees only their own
  // assignments (including members with serving.view.own but no schedule.view).
  if (can(user, "schedule.view") || can(user, "serving.view.own") || user.personId) {
    const assignments = await db.assignment.findMany({
      where: {
        orgId,
        startsAt: { gte: from, lt: to },
        status: { notIn: ["declined"] },
        ...(!can(user, "schedule.view") ? { personId: user.personId ?? "" } : {}),
      },
      include: {
        role: { select: { name: true } },
        event: { select: { name: true } },
        person: { select: { firstName: true, lastName: true } },
      },
      orderBy: { startsAt: "asc" },
      take: 300,
    });
    for (const a of assignments) {
      items.push({
        id: a.id,
        kind: "serving",
        title: `${a.role.name} · ${a.event.name}`,
        start: a.startsAt.toISOString(),
        end: (a.endsAt ?? a.startsAt).toISOString(),
        subtitle: `${a.person.firstName} ${a.person.lastName} · ${a.status}`,
        module: "volunteers",
        mine: a.personId === user.personId,
        status: a.status,
      });
    }
  }

  return items.sort((a, b) => a.start.localeCompare(b.start)).slice(0, 1000);
}
