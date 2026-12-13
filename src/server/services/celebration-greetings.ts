import { createHash } from "crypto";
import sharp from "sharp";
import { db } from "@/server/db";
import { audit } from "@/server/audit";
import { badRequest, forbidden, notFound } from "@/server/http";
import { can, type SessionUser } from "@/server/permissions";
import { deliverEmail, emailActive } from "@/server/services/integrations";
import { resolveOrgLogoUrl, serveOrgLogo } from "@/server/services/documents";

/**
 * Celebration greetings — auto-generated birthday & wedding-anniversary
 * messages with a branded card, delivered without any WhatsApp API:
 *
 *  • EMAIL  — sent to the celebrant through the church's own SMTP settings,
 *             with the designed card embedded in the message. Can run
 *             automatically on the day (see runCelebrationsAutomation) or be
 *             triggered by an admin.
 *  • WHATSAPP GROUP — no Cloud API dependency. The admin gets a ready-to-send
 *             message plus a downloaded card and a one-tap share link, so the
 *             greeting can be posted in the church group from any phone.
 *
 * Storage (no schema migration): greeting configuration and the sent log live
 * in `Organization.settings.celebrations`:
 *   { autoEmail, sendTime, groupLink, signature, birthdayTemplate,
 *     anniversaryTemplate, lastAutoRunDate, sentLog: { [key]: {...} } }
 */

const SETTINGS_KEY = "celebrations";
const ORG_TZ = process.env.ORG_TIMEZONE?.trim() || "Africa/Lagos";
const MAX_LOG_ENTRIES = 500;

export interface CelebrationGreetingSettings {
  autoEmail: boolean;
  /** Org-local "HH:MM" after which the daily automatic email may run. */
  sendTime: string;
  /** Optional https://chat.whatsapp.com/... invite link for the church group. */
  groupLink: string;
  signature: string;
  birthdayTemplate: string;
  anniversaryTemplate: string;
  lastAutoRunDate?: string;
}

export interface CelebrationGreetingSettingsView extends CelebrationGreetingSettings {
  emailConfigured: boolean;
  logoUrl: string | null;
  canManage: boolean;
}

const DEFAULT_SIGNATURE = "— The {church} Family";

const DEFAULT_BIRTHDAY_TEMPLATE = [
  "🎉 *Happy Birthday, {first_name}!* 🎂",
  "",
  "The {church} family celebrates you today. May this new year overflow with God's favour, joy, and fresh grace.",
  "",
  "{verse}",
  "",
  "{signature}",
].join("\n");

const DEFAULT_ANNIVERSARY_TEMPLATE = [
  "💍 *Happy Wedding Anniversary, {couple}!*",
  "",
  "Congratulations on {years} beautiful years of love and covenant. May your home continue to be filled with peace, laughter, and God's presence.",
  "",
  "{verse}",
  "",
  "{signature}",
].join("\n");

const VERSES = [
  "“The Lord bless you and keep you; the Lord make his face shine on you.” — Numbers 6:24–25",
  "“This is the day the Lord has made; let us rejoice and be glad in it.” — Psalm 118:24",
  "“May the God of hope fill you with all joy and peace.” — Romans 15:13",
  "“I can do all things through Christ who strengthens me.” — Philippians 4:13",
  "“Above all, love each other deeply, because love covers over a multitude of sins.” — 1 Peter 4:8",
  "“Rejoice in the Lord always. I will say it again: Rejoice!” — Philippians 4:4",
];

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

function readGreetingSettings(settings: OrgSettings): CelebrationGreetingSettings {
  const raw = settings[SETTINGS_KEY];
  const c = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const str = (k: string, fallback = "") => (typeof c[k] === "string" ? (c[k] as string) : fallback);
  return {
    autoEmail: c.autoEmail === true,
    sendTime: /^\d{2}:\d{2}$/.test(str("sendTime")) ? str("sendTime") : "07:00",
    groupLink: str("groupLink"),
    signature: str("signature", DEFAULT_SIGNATURE),
    birthdayTemplate: str("birthdayTemplate", DEFAULT_BIRTHDAY_TEMPLATE),
    anniversaryTemplate: str("anniversaryTemplate", DEFAULT_ANNIVERSARY_TEMPLATE),
    lastAutoRunDate: typeof c.lastAutoRunDate === "string" ? c.lastAutoRunDate : undefined,
  };
}

function greetingStore(settings: OrgSettings): Record<string, unknown> {
  const raw = settings[SETTINGS_KEY];
  return raw && typeof raw === "object" && !Array.isArray(raw) ? { ...(raw as Record<string, unknown>) } : {};
}

type SentLog = Record<string, { emailAt?: string; sharedAt?: string }>;

function readLog(store: Record<string, unknown>): SentLog {
  const raw = store.sentLog;
  return raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as SentLog) : {};
}

async function saveStore(orgId: string, store: Record<string, unknown>) {
  const org = await db.organization.findUnique({ where: { id: orgId }, select: { settings: true } });
  if (!org) throw notFound("Organization not found.");
  const settings = parseSettings(org.settings);
  settings[SETTINGS_KEY] = store;
  await db.organization.update({ where: { id: orgId }, data: { settings: JSON.stringify(settings) } });
}

function pruneLog(log: SentLog): SentLog {
  const entries = Object.entries(log);
  if (entries.length <= MAX_LOG_ENTRIES) return log;
  entries.sort((a, b) => {
    const at = (v?: string) => (v ? new Date(v).getTime() : 0);
    return at(b[1].emailAt ?? b[1].sharedAt) - at(a[1].emailAt ?? a[1].sharedAt);
  });
  return Object.fromEntries(entries.slice(0, MAX_LOG_ENTRIES));
}

/* ───────────────────────────── date helpers ───────────────────────────── */

function orgNow(tz = ORG_TZ): { year: number; month: number; day: number; hour: number; minute: number; dateKey: string; timeKey: string } {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false,
  }).formatToParts(new Date());
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? 0);
  const year = get("year"), month = get("month"), day = get("day");
  const hour = get("hour") % 24, minute = get("minute");
  const pad = (n: number) => String(n).padStart(2, "0");
  return { year, month, day, hour, minute, dateKey: `${year}-${pad(month)}-${pad(day)}`, timeKey: `${pad(hour)}:${pad(minute)}` };
}

function mdOf(d: Date, tz = ORG_TZ): { month: number; day: number } {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: tz, month: "2-digit", day: "2-digit" }).formatToParts(new Date(d));
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? 0);
  return { month: get("month"), day: get("day") };
}

function isLeap(y: number) {
  return (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
}

/** Feb 29 celebrations fall back to Feb 28 in non-leap years. */
function occursOn(date: Date, now: { year: number; month: number; day: number }, tz = ORG_TZ): boolean {
  const src = mdOf(date, tz);
  const targetDay = src.month === 2 && src.day === 29 && !isLeap(now.year) ? 28 : src.day;
  return src.month === now.month && targetDay === now.day;
}

function ageOn(birthdate: Date, now: { year: number; month: number; day: number }, tz = ORG_TZ): number {
  const b = mdOf(birthdate, tz);
  const by = Number(new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric" }).format(new Date(birthdate)));
  let age = now.year - by;
  if (now.month < b.month || (now.month === b.month && now.day < b.day)) age--;
  return Math.max(0, age);
}

function yearsOn(anniversary: Date, now: { year: number }, tz = ORG_TZ): number {
  const y = Number(new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric" }).format(new Date(anniversary)));
  return Math.max(0, now.year - y);
}

function displayDate(d: Date, tz = ORG_TZ): string {
  return new Intl.DateTimeFormat("en-US", { timeZone: tz, month: "long", day: "numeric" }).format(new Date(d));
}

/* ─────────────────────────── greeting building ─────────────────────────── */

export type GreetingType = "birthday" | "anniversary";

export interface CelebrationGreeting {
  key: string;
  personId: string;
  type: GreetingType;
  name: string;
  coupleName: string | null;
  firstName: string;
  age: number | null;
  years: number | null;
  dateLabel: string;
  campusName: string | null;
  email: string | null;
  /** Ready-to-post WhatsApp text (emoji + *bold*). */
  whatsappText: string;
  emailSubject: string;
  /** One-tap share URL — opens WhatsApp with the message prefilled. */
  shareUrl: string;
  /** Authenticated image endpoint for the designed card. */
  cardUrl: string;
  emailSentAt: string | null;
  sharedAt: string | null;
}

interface RawCelebrant {
  id: string;
  firstName: string;
  lastName: string;
  preferredName: string | null;
  email: string | null;
  birthdate: Date | null;
  weddingAnniversary: Date | null;
  homeCampusId: string | null;
  relationshipsTo: Array<{ toPerson: { firstName: string; lastName: string } | null }>;
}

function pickVerse(key: string): string {
  const h = createHash("sha256").update(key).digest();
  return VERSES[h[0] % VERSES.length];
}

function fillTemplate(template: string, vars: Record<string, string>): string {
  return template.replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? vars[k] : m));
}

function greetingVars(base: { church: string; firstName: string; name: string; couple: string; age: number | null; years: number | null; campus: string; signature: string; verse: string; date: string }): Record<string, string> {
  return {
    church: base.church,
    church_name: base.church,
    first_name: base.firstName,
    name: base.name,
    full_name: base.name,
    couple: base.couple,
    age: base.age != null ? String(base.age) : "",
    years: base.years != null ? String(base.years) : "",
    campus: base.campus,
    signature: base.signature,
    verse: base.verse,
    date: base.date,
  };
}

async function orgContext(orgId: string) {
  const org = await db.organization.findUnique({
    where: { id: orgId },
    select: { id: true, name: true, settings: true, timezone: true },
  });
  if (!org) throw notFound("Organization not found.");
  const settings = parseSettings(org.settings);
  return { org, settings, greeting: readGreetingSettings(settings) };
}

async function loadCelebrant(orgId: string, personId: string): Promise<RawCelebrant> {
  const person = await db.person.findFirst({
    where: { orgId, id: personId, deletedAt: null },
    select: {
      id: true, firstName: true, lastName: true, preferredName: true, email: true,
      birthdate: true, weddingAnniversary: true, homeCampusId: true,
      relationshipsTo: { where: { type: "spouse" }, select: { toPerson: { select: { firstName: true, lastName: true } } } },
    },
  });
  if (!person) throw notFound("Person not found.");
  return person;
}

async function campusName(orgId: string, id: string | null): Promise<string> {
  if (!id) return "";
  const c = await db.campus.findFirst({ where: { orgId, id, deletedAt: null }, select: { name: true } });
  return c?.name ?? "";
}

async function buildGreeting(
  org: { id: string; name: string },
  cfg: CelebrationGreetingSettings,
  person: RawCelebrant,
  type: GreetingType,
  now: { year: number; month: number; day: number; dateKey: string },
): Promise<CelebrationGreeting | null> {
  const date = type === "birthday" ? person.birthdate : person.weddingAnniversary;
  if (!date) return null;

  const first = person.preferredName?.trim() || person.firstName;
  const name = `${person.firstName} ${person.lastName}`.trim();
  const spouse = person.relationshipsTo[0]?.toPerson;
  const spouseName = spouse ? `${spouse.firstName} ${spouse.lastName}`.trim() : null;
  const couple = spouseName ? `${name} & ${spouseName}` : name;
  const age = type === "birthday" ? ageOn(date, now) : null;
  const years = type === "anniversary" ? yearsOn(date, now) : null;
  const campus = await campusName(org.id, person.homeCampusId);
  const key = `${person.id}|${type}|${now.dateKey}`;
  const verse = pickVerse(key);
  const signature = fillTemplate(cfg.signature || DEFAULT_SIGNATURE, { church: org.name });
  const template = type === "birthday" ? cfg.birthdayTemplate : cfg.anniversaryTemplate;

  const text = fillTemplate(template, greetingVars({
    church: org.name, firstName: first, name, couple, age, years,
    campus, signature, verse, date: displayDate(date),
  })).replace(/[ \t]+\n/g, "\n").trim();

  const subjectTemplate = type === "birthday"
    ? "🎂 Happy Birthday, {first_name}!"
    : "💍 Happy Wedding Anniversary, {couple}!";
  const emailSubject = fillTemplate(subjectTemplate, greetingVars({
    church: org.name, firstName: first, name, couple, age, years, campus, signature, verse, date: displayDate(date),
  }));

  return {
    key,
    personId: person.id,
    type,
    name,
    coupleName: spouseName,
    firstName: first,
    age,
    years,
    dateLabel: displayDate(date),
    campusName: campus || null,
    email: person.email,
    whatsappText: text,
    emailSubject,
    shareUrl: `https://wa.me/?text=${encodeURIComponent(text)}`,
    cardUrl: `/api/v1/celebrations/card/${person.id}?type=${type}`,
    emailSentAt: null,
    sharedAt: null,
  };
}

/* ───────────────────────────── public API ───────────────────────────── */

/** Today's birthdays + anniversaries with generated text, for the admin UI. */
export async function listTodayGreetings(user: SessionUser): Promise<CelebrationGreeting[]> {
  if (!can(user, "celebrations.view")) throw forbidden("Requires celebrations.view.");
  const { org, greeting, settings } = await orgContext(user.orgId);
  const now = orgNow(org.timezone || ORG_TZ);
  const log = readLog(greetingStore(settings));

  const people = await db.person.findMany({
    where: {
      orgId: org.id,
      deletedAt: null,
      status: "active",
      OR: [{ birthdate: { not: null } }, { weddingAnniversary: { not: null } }],
    },
    select: {
      id: true, firstName: true, lastName: true, preferredName: true, email: true,
      birthdate: true, weddingAnniversary: true, homeCampusId: true,
      relationshipsTo: { where: { type: "spouse" }, select: { toPerson: { select: { firstName: true, lastName: true } } } },
    },
    orderBy: [{ firstName: "asc" }],
    take: 10_000,
  });

  const out: CelebrationGreeting[] = [];
  for (const p of people) {
    if (p.birthdate && occursOn(p.birthdate, now, org.timezone || ORG_TZ)) {
      const g = await buildGreeting(org, greeting, p, "birthday", now);
      if (g) {
        const entry = log[g.key];
        out.push({ ...g, emailSentAt: entry?.emailAt ?? null, sharedAt: entry?.sharedAt ?? null });
      }
    }
    if (p.weddingAnniversary && occursOn(p.weddingAnniversary, now, org.timezone || ORG_TZ)) {
      const g = await buildGreeting(org, greeting, p, "anniversary", now);
      if (g) {
        const entry = log[g.key];
        out.push({ ...g, emailSentAt: entry?.emailAt ?? null, sharedAt: entry?.sharedAt ?? null });
      }
    }
  }
  out.sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name) : a.type === "birthday" ? -1 : 1));
  return out;
}

/** Generate one greeting on demand (e.g. row action). */
export async function getGreeting(user: SessionUser, personId: string, type: GreetingType): Promise<CelebrationGreeting> {
  if (!can(user, "celebrations.view")) throw forbidden("Requires celebrations.view.");
  if (type !== "birthday" && type !== "anniversary") throw badRequest("Invalid greeting type.");
  const { org, greeting, settings } = await orgContext(user.orgId);
  const now = orgNow(org.timezone || ORG_TZ);
  const person = await loadCelebrant(org.id, personId);
  const g = await buildGreeting(org, greeting, person, type, now);
  if (!g) throw badRequest(type === "birthday" ? "This person has no birthday on file." : "This person has no wedding anniversary on file.");
  const entry = readLog(greetingStore(settings))[g.key];
  return { ...g, emailSentAt: entry?.emailAt ?? null, sharedAt: entry?.sharedAt ?? null };
}

export async function getGreetingSettings(user: SessionUser): Promise<CelebrationGreetingSettingsView> {
  if (!can(user, "celebrations.view")) throw forbidden("Requires celebrations.view.");
  const { org, greeting } = await orgContext(user.orgId);
  const logoUrl = await resolveOrgLogoUrl(org.id, org.settings).catch(() => null);
  return {
    ...greeting,
    emailConfigured: await emailActive(org.id),
    logoUrl,
    canManage: can(user, "admin.manage"),
  };
}

export async function updateGreetingSettings(
  user: SessionUser,
  body: Partial<CelebrationGreetingSettings>,
  meta: { ip?: string; userAgent?: string },
): Promise<CelebrationGreetingSettingsView> {
  if (!can(user, "admin.manage")) throw forbidden('Requires "admin.manage" to change greeting settings.');
  const { org, settings } = await orgContext(user.orgId);
  const current = greetingStore(settings);
  const next: Record<string, unknown> = { ...current };

  if (body.autoEmail !== undefined) next.autoEmail = body.autoEmail === true;
  if (body.sendTime !== undefined) {
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(String(body.sendTime))) throw badRequest("Send time must be HH:MM (24-hour).");
    next.sendTime = body.sendTime;
  }
  if (body.groupLink !== undefined) {
    const link = String(body.groupLink ?? "").trim();
    if (link && !/^https:\/\/(chat\.whatsapp\.com|wa\.me)\//i.test(link)) {
      throw badRequest("Group link must start with https://chat.whatsapp.com/ (or https://wa.me/).");
    }
    next.groupLink = link;
  }
  if (body.signature !== undefined) next.signature = String(body.signature ?? "").slice(0, 200);
  if (body.birthdayTemplate !== undefined) next.birthdayTemplate = String(body.birthdayTemplate ?? "").slice(0, 2000);
  if (body.anniversaryTemplate !== undefined) next.anniversaryTemplate = String(body.anniversaryTemplate ?? "").slice(0, 2000);

  await saveStore(org.id, next);
  await audit({
    orgId: org.id, actor: user, action: "celebrations.greeting_settings.update", entityType: "organization", entityId: org.id,
    after: { autoEmail: next.autoEmail ?? false, sendTime: next.sendTime ?? "07:00", groupLink: Boolean(next.groupLink) },
    ip: meta.ip, userAgent: meta.userAgent,
  });
  return getGreetingSettings(user);
}

/* ─────────────────────────────── sending ─────────────────────────────── */

function whatsappToEmailHtml(text: string): string {
  return text
    .replace(/[*_~]/g, "")
    .split(/\n{2,}/)
    .map((para) => `<p style="margin:0 0 14px;line-height:1.65;color:#334155;font-size:15px;">${para.replace(/\n/g, "<br/>")}</p>`)
    .join("");
}

function emailShell(opts: { orgName: string; subject: string; bodyHtml: string; logoCid: string | null; cardCid: string | null }): string {
  const { orgName, subject, bodyHtml, logoCid, cardCid } = opts;
  return `<!DOCTYPE html>
<html><head><meta charset="utf-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/><title>${subject}</title></head>
<body style="margin:0;padding:0;background:#f1f5f9;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f1f5f9;padding:28px 12px;">
    <tr><td align="center">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border-radius:20px;overflow:hidden;box-shadow:0 12px 32px rgba(15,23,42,.08);">
        <tr><td style="background:linear-gradient(135deg,#1e1b4b 0%,#4338ca 55%,#b45309 100%);padding:28px 28px 24px;text-align:center;">
          ${logoCid ? `<img src="cid:${logoCid}" alt="${orgName}" width="64" height="64" style="display:block;margin:0 auto 12px;border-radius:16px;background:#ffffff;padding:8px;object-fit:contain;"/>` : ""}
          <div style="color:#fde68a;font-size:11px;letter-spacing:.24em;text-transform:uppercase;font-weight:700;">${orgName}</div>
          <div style="color:#ffffff;font-size:22px;font-weight:700;margin-top:6px;">${subject.replace(/[<>&]/g, "")}</div>
        </td></tr>
        <tr><td style="padding:24px 28px 8px;">
          ${cardCid ? `<img src="cid:${cardCid}" alt="Greeting card" width="504" style="display:block;width:100%;max-width:504px;height:auto;border-radius:16px;margin:0 auto 18px;"/>` : ""}
          ${bodyHtml}
        </td></tr>
        <tr><td style="padding:8px 28px 28px;">
          <div style="border-top:1px solid #e2e8f0;padding-top:14px;color:#94a3b8;font-size:11px;text-align:center;line-height:1.6;">
            Sent with love from ${orgName}.<br/>You are receiving this because you are part of our church family.
          </div>
        </td></tr>
      </table>
    </td></tr>
  </table>
</body></html>`;
}

/** Send (or resend) the branded email greeting for one celebration. */
export async function sendGreetingEmail(
  user: SessionUser,
  personId: string,
  type: GreetingType,
  meta: { ip?: string; userAgent?: string },
): Promise<{ ok: boolean; error?: string; sentAt?: string }> {
  if (!can(user, "celebrations.view")) throw forbidden("Requires celebrations.view.");
  if (!can(user, "people.edit")) throw forbidden("Requires people.edit to send greetings.");
  const greeting = await getGreeting(user, personId, type);
  if (!greeting.email) return { ok: false, error: "No email address on file for this person." };
  if (!(await emailActive(user.orgId))) return { ok: false, error: "Email (SMTP) is not configured for this church." };

  const { org, settings, greeting: cfg } = await orgContext(user.orgId);
  const card = await renderGreetingCard(user.orgId, greeting, cfg, org.name);
  const logo = await loadLogoBuffer(user.orgId);
  const attachments: { filename: string; content: Buffer; cid?: string }[] = [
    { filename: "celebration-card.png", content: card, cid: "greeting-card" },
  ];
  if (logo) attachments.push({ filename: "church-logo.png", content: logo, cid: "church-logo" });
  const logoCid = logo ? "church-logo" : null;
  const html = emailShell({
    orgName: org.name,
    subject: greeting.emailSubject,
    bodyHtml: whatsappToEmailHtml(greeting.whatsappText),
    logoCid,
    cardCid: "greeting-card",
  });

  const res = await deliverEmail(user.orgId, greeting.email, greeting.emailSubject, greeting.whatsappText, html, attachments);
  if (!res.ok) return { ok: false, error: res.error ?? "Could not send email." };

  const sentAt = new Date().toISOString();
  const store = greetingStore(settings);
  const log = readLog(store);
  log[greeting.key] = { ...(log[greeting.key] ?? {}), emailAt: sentAt };
  store.sentLog = pruneLog(log);
  await saveStore(org.id, store);

  await audit({
    orgId: org.id, actor: user, action: "celebrations.greeting_email", entityType: "person", entityId: personId,
    after: { type, email: greeting.email, sentAt }, ip: meta.ip, userAgent: meta.userAgent,
  });
  return { ok: true, sentAt };
}

/** Mark the greeting as shared to WhatsApp (admin posted it in the group). */
export async function markGreetingShared(
  user: SessionUser,
  personId: string,
  type: GreetingType,
): Promise<{ ok: true; sharedAt: string }> {
  if (!can(user, "celebrations.view")) throw forbidden("Requires celebrations.view.");
  const greeting = await getGreeting(user, personId, type);
  const { org, settings } = await orgContext(user.orgId);
  const store = greetingStore(settings);
  const log = readLog(store);
  const sharedAt = new Date().toISOString();
  log[greeting.key] = { ...(log[greeting.key] ?? {}), sharedAt };
  store.sentLog = pruneLog(log);
  await saveStore(org.id, store);
  return { ok: true, sharedAt };
}

/* ───────────────────────────── card rendering ───────────────────────────── */

function escapeXml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");
}

/** Break a line into rows of at most `max` characters (word-aware). */
function wrap(text: string, max: number, maxLines = 3): string[] {
  const words = text.split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let current = "";
  for (const w of words) {
    const next = current ? `${current} ${w}` : w;
    if (next.length > max && current) {
      lines.push(current);
      current = w;
      if (lines.length >= maxLines) break;
    } else {
      current = next;
    }
  }
  if (current && lines.length < maxLines) lines.push(current);
  return lines;
}

async function loadLogoBuffer(orgId: string): Promise<Buffer | null> {
  try {
    const res = await serveOrgLogo(orgId);
    if (!res.ok) return null;
    const ab = await res.arrayBuffer();
    return Buffer.from(ab);
  } catch {
    return null;
  }
}

/** Render the 1080×1080 branded greeting card as PNG. */
export async function renderGreetingCard(
  orgId: string,
  greeting: CelebrationGreeting,
  cfg: CelebrationGreetingSettings,
  orgName: string,
): Promise<Buffer> {
  const logo = await loadLogoBuffer(orgId);
  const logoData = logo ? `data:image/png;base64,${logo.toString("base64")}` : null;
  const isBirthday = greeting.type === "birthday";
  const headline = isBirthday ? "HAPPY BIRTHDAY" : "HAPPY ANNIVERSARY";
  const accent = isBirthday ? "#f59e0b" : "#fb7185";
  const accentSoft = isBirthday ? "#fde68a" : "#fecdd3";
  const mainName = isBirthday ? greeting.name : (greeting.coupleName ? `${greeting.name} & ${greeting.coupleName}` : greeting.name);
  const nameLines = wrap(mainName, 18, 3);
  const sub = isBirthday
    ? (greeting.age != null ? `Celebrating ${greeting.age} wonderful years` : "A day of joy and thanksgiving")
    : (greeting.years != null ? `${greeting.years} years of love and covenant` : "A marriage worth celebrating");
  const signature = fillTemplate(cfg.signature || DEFAULT_SIGNATURE, { church: orgName });

  // Enhanced font sizes for better visibility on dark background
  const nameFont = nameLines.length > 1 ? 78 : 96;
  const nameStart = 500 - (nameLines.length - 1) * (nameFont * 0.56);

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1080" height="1080" viewBox="0 0 1080 1080">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#141033"/>
      <stop offset="0.55" stop-color="#2b2170"/>
      <stop offset="1" stop-color="#0b3b39"/>
    </linearGradient>
    <radialGradient id="glow" cx="0.15" cy="0.05" r="0.9">
      <stop offset="0" stop-color="${accent}" stop-opacity="0.42"/>
      <stop offset="1" stop-color="${accent}" stop-opacity="0"/>
    </radialGradient>
    <radialGradient id="glow2" cx="0.9" cy="1" r="0.8">
      <stop offset="0" stop-color="#38bdf8" stop-opacity="0.22"/>
      <stop offset="1" stop-color="#38bdf8" stop-opacity="0"/>
    </radialGradient>
    <linearGradient id="gold" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0" stop-color="${accentSoft}"/>
      <stop offset="0.5" stop-color="${accent}"/>
      <stop offset="1" stop-color="${accentSoft}"/>
    </linearGradient>
  </defs>
  <rect width="1080" height="1080" fill="url(#bg)"/>
  <rect width="1080" height="1080" fill="url(#glow)"/>
  <rect width="1080" height="1080" fill="url(#glow2)"/>
  <circle cx="90" cy="980" r="210" fill="${accent}" opacity="0.07"/>
  <circle cx="1010" cy="120" r="180" fill="#ffffff" opacity="0.05"/>
  <circle cx="1000" cy="1000" r="120" fill="${accentSoft}" opacity="0.06"/>
  <rect x="40" y="40" width="1000" height="1000" rx="44" fill="none" stroke="url(#gold)" stroke-opacity="0.55" stroke-width="2"/>
  <rect x="58" y="58" width="964" height="964" rx="34" fill="none" stroke="#ffffff" stroke-opacity="0.08" stroke-width="1"/>

  ${logoData ? `<rect x="490" y="92" width="100" height="100" rx="24" fill="#ffffff" opacity="0.96"/><image href="${logoData}" x="502" y="104" width="76" height="76" preserveAspectRatio="xMidYMid meet"/>` : `<circle cx="540" cy="142" r="46" fill="#ffffff" opacity="0.12"/>`}
  <text x="540" y="236" text-anchor="middle" font-family="Helvetica, Arial, sans-serif" font-size="21" letter-spacing="9" fill="${accentSoft}" font-weight="700" stroke="#000" stroke-width="2">${escapeXml(orgName.toUpperCase())}</text>

  <text x="540" y="330" text-anchor="middle" font-family="Georgia, 'Times New Roman', serif" font-size="48" letter-spacing="6" fill="#ffffff" stroke="#000" stroke-width="2">${headline}</text>
  <line x1="410" y1="360" x2="670" y2="360" stroke="url(#gold)" stroke-width="2"/>
  <text x="540" y="398" text-anchor="middle" font-family="Helvetica, Arial, sans-serif" font-size="19" letter-spacing="3" fill="#c7d2fe" opacity="0.9">${escapeXml(isBirthday ? displayDateToday(greeting) : displayDateToday(greeting))}</text>

  ${nameLines.map((line, i) => `<text x="540" y="${nameStart + i * nameFont * 0.94}" text-anchor="middle" font-family="Georgia, 'Times New Roman', serif" font-size="${nameFont}" font-weight="700" fill="#ffffff" stroke="#000" stroke-width="2">${escapeXml(line)}</text>`).join("")}

  <text x="540" y="${nameStart + nameLines.length * nameFont * 0.94 + 26}" text-anchor="middle" font-family="Helvetica, Arial, sans-serif" font-size="28" fill="${accentSoft}" stroke="#000" stroke-width="1">${escapeXml(sub)}</text>

  <text x="540" y="790" text-anchor="middle" font-family="Georgia, 'Times New Roman', serif" font-style="italic" font-size="27" fill="#e2e8f0" stroke="#000" stroke-width="1">“${escapeXml(greeting.type === "birthday" ? "May this new year overflow with God's favour and joy." : "May your home be filled with peace, love and God's presence.")}”</text>

  <line x1="420" y1="846" x2="660" y2="846" stroke="#ffffff" stroke-opacity="0.18" stroke-width="1"/>
  <text x="540" y="892" text-anchor="middle" font-family="Helvetica, Arial, sans-serif" font-size="22" fill="#cbd5e1" stroke="#000" stroke-width="1">${escapeXml(signature)}</text>
  <text x="540" y="1000" text-anchor="middle" font-family="Helvetica, Arial, sans-serif" font-size="18" letter-spacing="4" fill="#94a3b8" stroke="#000" stroke-width="1">CELEBRATING TOGETHER</text>
</svg>`;

  return sharp(Buffer.from(svg)).png({ compressionLevel: 9 }).toBuffer();
}

function displayDateToday(g: CelebrationGreeting): string {
  return g.dateLabel.toUpperCase();
}

/** Authenticated card bytes for the app preview / download. */
export async function greetingCardPng(user: SessionUser, personId: string, type: GreetingType): Promise<Buffer> {
  const greeting = await getGreeting(user, personId, type);
  const { org, greeting: cfg } = await orgContext(user.orgId);
  return renderGreetingCard(org.id, greeting, cfg, org.name);
}

/* ───────────────────────────── automation ───────────────────────────── */

/**
 * Daily automatic email pass for one org (idempotent per celebration/day).
 * Called by the cron seam and opportunistically when admins open the module.
 */
export async function runCelebrationAutomationForOrg(orgId: string, opts: { force?: boolean } = {}) {
  const { org, settings, greeting } = await orgContext(orgId);
  if (!greeting.autoEmail && !opts.force) return { sent: 0, skipped: 0, reason: "auto_email_off" };
  if (!(await emailActive(orgId)) && !opts.force) return { sent: 0, skipped: 0, reason: "email_not_configured" };

  const now = orgNow(org.timezone || ORG_TZ);
  if (!opts.force && now.timeKey < greeting.sendTime) return { sent: 0, skipped: 0, reason: "before_send_time" };
  if (!opts.force && greeting.lastAutoRunDate === now.dateKey) return { sent: 0, skipped: 0, reason: "already_ran" };

  const people = await db.person.findMany({
    where: { orgId, deletedAt: null, status: "active", OR: [{ birthdate: { not: null } }, { weddingAnniversary: { not: null } }] },
    select: {
      id: true, firstName: true, lastName: true, preferredName: true, email: true,
      birthdate: true, weddingAnniversary: true, homeCampusId: true,
      relationshipsTo: { where: { type: "spouse" }, select: { toPerson: { select: { firstName: true, lastName: true } } } },
    },
    take: 10_000,
  });

  const store = greetingStore(settings);
  const log = readLog(store);
  let sent = 0, skipped = 0;
  for (const p of people) {
    const bday = p.birthdate && occursOn(p.birthdate, now, org.timezone || ORG_TZ);
    const ann = p.weddingAnniversary && occursOn(p.weddingAnniversary, now, org.timezone || ORG_TZ);
    // Only generate one type per person per day — prioritize birthday if both fall on same day.
    const types: GreetingType[] = bday && ann ? ["birthday"] : bday ? ["birthday"] : ann ? ["anniversary"] : [];
    for (const type of types) {
      const g = await buildGreeting(org, greeting, p, type, now);
      if (!g) continue;
      if (!g.email) { skipped++; continue; }
      if (log[g.key]?.emailAt) { skipped++; continue; }
      const card = await renderGreetingCard(org.id, g, greeting, org.name);
      const logo = await loadLogoBuffer(org.id);
      const attachments: { filename: string; content: Buffer; cid?: string }[] = [
        { filename: "celebration-card.png", content: card, cid: "greeting-card" },
      ];
      if (logo) attachments.push({ filename: "church-logo.png", content: logo, cid: "church-logo" });
      const html = emailShell({
        orgName: org.name, subject: g.emailSubject, bodyHtml: whatsappToEmailHtml(g.whatsappText),
        logoCid: logo ? "church-logo" : null, cardCid: "greeting-card",
      });
      const res = await deliverEmail(orgId, g.email, g.emailSubject, g.whatsappText, html, attachments);
      if (res.ok) {
        log[g.key] = { ...(log[g.key] ?? {}), emailAt: new Date().toISOString() };
        sent++;
      } else {
        skipped++;
      }
    }
  }
  store.sentLog = pruneLog(log);
  store.lastAutoRunDate = now.dateKey;
  await saveStore(orgId, store);
  return { sent, skipped, date: now.dateKey };
}

/** Cron pass across every org that enabled automatic greetings. */
export async function runCelebrationsAutomation(): Promise<{ orgs: number; sent: number; skipped: number }> {
  const orgs = await db.organization.findMany({
    where: { deletedAt: null, status: "active" },
    select: { id: true, settings: true },
  });
  let sent = 0, skipped = 0, touched = 0;
  for (const org of orgs) {
    const cfg = readGreetingSettings(parseSettings(org.settings));
    if (!cfg.autoEmail) continue;
    try {
      const r = await runCelebrationAutomationForOrg(org.id);
      if (r.sent > 0) touched++;
      sent += r.sent;
      skipped += r.skipped;
    } catch {
      /* one org's failure must not stop the rest */
    }
  }
  return { orgs: touched, sent, skipped };
}
