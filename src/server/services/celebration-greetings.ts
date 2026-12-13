import { createHash } from "crypto";
import { createElement as h, type CSSProperties } from "react";
import { ImageResponse } from "next/og";
import { db } from "@/server/db";
import { audit } from "@/server/audit";
import { badRequest, forbidden, notFound } from "@/server/http";
import { can, type SessionUser } from "@/server/permissions";
import { deliverEmail, emailActive } from "@/server/services/integrations";
import { resolveOrgLogoUrl, serveOrgLogo } from "@/server/services/documents";
import { CELEBRATION_FONT_BASE64 } from "@/server/services/celebration-font";

/**
 * Celebration greetings — modern birthday & wedding-anniversary engine.
 *
 *  • AUTO-GENERATE — the daily scheduler builds one greeting per celebrant per
 *    day (birthday wins when both dates coincide; never both together).
 *  • AUTO-EMAIL — the celebrant receives a designed HTML email through the
 *    church's own SMTP, with the 1080×1080 branded card and church logo
 *    embedded as inline CID images (no broken-image placeholders).
 *  • WHATSAPP GROUP — no Cloud API (groups cannot be posted to by any official
 *    API). The system auto-prepares the message + card; the admin posts with a
 *    single tap that copies the text, downloads the card, opens the group and
 *    records the share.
 *
 * Storage (no schema migration): `Organization.settings.celebrations` holds
 * { autoEmail, sendTime, groupLink, signature, birthdayTemplate,
 *   anniversaryTemplate, lastAutoRunDate, sentLog: { [key]: {...} } }.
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

/**
 * Rolling pools of freshly worded wishes. Each person gets a different greeting
 * on their day (selected by a stable hash of person + type + date), so the
 * system never sends the same message to everyone or repeats yesterday's wording.
 * An admin who edits the template in settings always overrides these defaults.
 */
const BIRTHDAY_WISHES = [
  "🎉 *Happy Birthday, {first_name}!* 🎂\n\nThe {church} family celebrates you today. May this new year overflow with God's favour, joy, and fresh grace.\n\n{verse}\n\n{signature}",
  "🎂 *Another beautiful year, {first_name}!*\n\nWe thank God for your life and the light you bring to {church}. May your days be long, your heart be glad, and your steps be guided.\n\n{verse}\n\n{signature}",
  "✨ *Happy Birthday, {name}!*\n\nToday we rejoice with you, {first_name}. May the Lord surround you with good friends, sound health and a peace that lasts.\n\n{verse}\n\n{signature}",
  "🙌 *Celebrating you, {first_name}!*\n\nIt is a joy to have you in the {church} family. May this birthday usher in a season of breakthrough, laughter and answered prayer.\n\n{verse}\n\n{signature}",
  "🎁 *Happy Birthday, {first_name}!*\n\nMay God's kindness chase you all your days, and may you keep growing in grace, wisdom and joy. We love you dearly.\n\n{verse}\n\n{signature}",
  "🌿 *A joyful birthday to you, {name}!*\n\nFrom all of us at {church}: may your life bear much fruit, your faith stay strong and your home be filled with gladness.\n\n{verse}\n\n{signature}",
];

const ANNIVERSARY_WISHES = [
  "💍 *Happy Wedding Anniversary, {couple}!*\n\nCongratulations on {years} beautiful years of love and covenant. May your home continue to be filled with peace, laughter, and God's presence.\n\n{verse}\n\n{signature}",
  "❤️ *Happy Anniversary, {couple}!*\n\nToday we celebrate the love God planted in your home. May your bond grow stronger, your joy deeper, and your years many.\n\n{verse}\n\n{signature}",
  "🕊️ *Celebrating your marriage, {couple}!*\n\nWhat a gift you have been to each other and to {church}. May the Lord keep your love fresh, patient and full of grace.\n\n{verse}\n\n{signature}",
  "✨ *Happy Anniversary, {name}!*\n\nMay the God who joined you two continue to guide your home with wisdom, laughter and unwavering love.\n\n{verse}\n\n{signature}",
  "🌿 *Many more years, {couple}!*\n\nWe rejoice with you today. May your marriage be a testimony of faithfulness, warmth and joy in {church} and beyond.\n\n{verse}\n\n{signature}",
];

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
    // Auto-email is on by default so greetings actually go out once SMTP is set.
    autoEmail: c.autoEmail !== false,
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

function hashByte(key: string): number {
  return createHash("sha256").update(key).digest()[0];
}

function pickVerse(key: string): string {
  return VERSES[hashByte(`verse|${key}`) % VERSES.length];
}

/** Pick a distinct wish per person/type/day (stable, so re-renders are identical). */
function pickWish(key: string, type: GreetingType): string {
  const pool = type === "birthday" ? BIRTHDAY_WISHES : ANNIVERSARY_WISHES;
  return pool[hashByte(`wish|${key}`) % pool.length];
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
  const defaultTemplate = type === "birthday" ? DEFAULT_BIRTHDAY_TEMPLATE : DEFAULT_ANNIVERSARY_TEMPLATE;
  const configured = type === "birthday" ? cfg.birthdayTemplate : cfg.anniversaryTemplate;
  // Default settings => auto-generate a fresh wish per person/type/day. A custom
  // template saved by an admin still takes precedence.
  const template = !configured || configured === defaultTemplate ? pickWish(key, type) : configured;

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
    // One celebration type per person per day — never both at once.
    // If birthday and anniversary fall on the same day, birthday wins.
    const bday = p.birthdate && occursOn(p.birthdate, now, org.timezone || ORG_TZ);
    const ann = p.weddingAnniversary && occursOn(p.weddingAnniversary, now, org.timezone || ORG_TZ);
    const types: GreetingType[] = bday && ann ? ["birthday"] : bday ? ["birthday"] : ann ? ["anniversary"] : [];
    for (const type of types) {
      const g = await buildGreeting(org, greeting, p, type, now);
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

/** Escape untrusted greeting text for safe HTML embedding. */
function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/** Turn the WhatsApp-style message into a designed HTML email body. */
function whatsappToEmailHtml(text: string): string {
  const inline = (s: string) =>
    escapeHtml(s)
      .replace(/\*([^*]+)\*/g, "<strong>$1</strong>")
      .replace(/_([^_]+)_/g, "<em>$1</em>");
  return text
    .split(/\n{2,}/)
    .map((para) => {
      const lines = para.split("\n").map(inline).join("<br/>");
      const isHeading = /^\s*[🎉💍🎂]/.test(para);
      return isHeading
        ? `<p style="margin:0 0 16px;line-height:1.5;color:#1e293b;font-size:21px;font-weight:700;">${lines}</p>`
        : `<p style="margin:0 0 14px;line-height:1.7;color:#475569;font-size:15px;">${lines}</p>`;
    })
    .join("");
}

/** Modern, responsive email shell with inline logo and greeting-card images. */
function emailShell(opts: { orgName: string; subject: string; bodyHtml: string; logoCid: string | null; cardCid: string | null }): string {
  const { orgName, subject, bodyHtml, logoCid, cardCid } = opts;
  const org = escapeHtml(orgName);
  const title = escapeHtml(subject.replace(/[🎉💍🎂]/g, "").trim());
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/>
<meta name="x-apple-disable-message-reformatting"/><title>${title}</title></head>
<body style="margin:0;padding:0;background:#eef2f7;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;">
  <div style="display:none;max-height:0;overflow:hidden;opacity:0;">${title} — a celebration from ${org}</div>
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#eef2f7;padding:32px 12px;">
    <tr><td align="center">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border-radius:24px;overflow:hidden;box-shadow:0 18px 44px rgba(15,23,42,.10);">
        <tr><td style="background:linear-gradient(135deg,#171442 0%,#3b2f9e 52%,#0f766e 100%);padding:32px 28px 26px;text-align:center;">
          ${logoCid ? `<img src="cid:${logoCid}" alt="${org}" width="72" height="72" style="display:block;margin:0 auto 14px;border-radius:18px;background:#ffffff;padding:8px;object-fit:contain;box-shadow:0 6px 18px rgba(0,0,0,.18);"/>` : ""}
          <div style="color:#fcd34d;font-size:11px;letter-spacing:.28em;text-transform:uppercase;font-weight:700;">${org}</div>
          <div style="color:#ffffff;font-size:24px;font-weight:700;margin-top:8px;line-height:1.3;">${title}</div>
          <div style="width:48px;height:3px;border-radius:3px;background:linear-gradient(90deg,#fcd34d,#f472b6);margin:16px auto 0;"></div>
        </td></tr>
        ${cardCid ? `<tr><td style="padding:26px 28px 4px;text-align:center;"><img src="cid:${cardCid}" alt="Celebration card" width="504" style="display:block;width:100%;max-width:504px;height:auto;border-radius:16px;margin:0 auto;box-shadow:0 10px 28px rgba(15,23,42,.14);"/></td></tr>` : ""}
        <tr><td style="padding:${cardCid ? "18px" : "28px"} 32px 8px;">
          <div style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:16px;padding:20px 22px;">${bodyHtml}</div>
        </td></tr>
        <tr><td style="padding:14px 28px 30px;">
          <div style="border-top:1px solid #e2e8f0;padding-top:16px;color:#94a3b8;font-size:11px;text-align:center;line-height:1.7;">
            Sent with love from <strong style="color:#64748b;">${org}</strong>.<br/>You are receiving this because you are part of our church family.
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
  if (!can(user, "people.edit") && !can(user, "admin.manage")) {
    throw forbidden("Requires people.edit or admin.manage to send greetings.");
  }
  const greeting = await getGreeting(user, personId, type);
  if (!greeting.email) return { ok: false, error: "No email address on file for this person." };
  if (!(await emailActive(user.orgId))) return { ok: false, error: "Email (SMTP) is not configured for this church." };

  const { org, settings, greeting: cfg } = await orgContext(user.orgId);
  // Design + render once: the same PNG is embedded in the email and downloadable for WhatsApp.
  const card = await renderGreetingCard(org.id, greeting, cfg, org.name);
  const logo = await loadLogoBuffer(org.id);
  const attachments: { filename: string; content: Buffer; cid?: string }[] = [
    { filename: "celebration-card.png", content: card, cid: "greeting-card" },
  ];
  if (logo) attachments.push({ filename: "church-logo.png", content: logo, cid: "church-logo" });
  const html = emailShell({
    orgName: org.name,
    subject: greeting.emailSubject,
    bodyHtml: whatsappToEmailHtml(greeting.whatsappText),
    logoCid: logo ? "church-logo" : null,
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
    if (res.ok) return Buffer.from(await res.arrayBuffer());
    // External logo URLs are returned as a 302 with an empty body — follow it.
    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get("location");
      if (location && /^https?:\/\//i.test(location)) {
        const followed = await fetch(location, { signal: AbortSignal.timeout(8000) });
        if (followed.ok) return Buffer.from(await followed.arrayBuffer());
      }
    }
    return null;
  } catch {
    return null;
  }
}

/** Render the 1080×1080 branded greeting card as PNG (modern, high contrast). */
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
  const eyebrow = isBirthday ? "BIRTHDAY CELEBRATION" : "ANNIVERSARY CELEBRATION";
  const accent = isBirthday ? "#f59e0b" : "#fb7185";
  const accentSoft = isBirthday ? "#fde68a" : "#fecdd3";
  const mainName = isBirthday ? greeting.name : (greeting.coupleName ? `${greeting.name} & ${greeting.coupleName}` : greeting.name);
  const nameLines = wrap(mainName, 17, 2);
  // The card celebrates the person, not a number — no age/years shown anywhere.
  const sub = isBirthday
    ? "A day of joy and thanksgiving"
    : "A lifetime of love and covenant";
  const signature = fillTemplate(cfg.signature || DEFAULT_SIGNATURE, { church: orgName });

  // Deterministic scripture, split into text + reference for a designed layout.
  const verseFull = pickVerse(greeting.key);
  const splitAt = verseFull.indexOf(" — ");
  const verseText = splitAt >= 0 ? verseFull.slice(0, splitAt).replace(/^“|”$/g, "") : verseFull;
  const verseRef = splitAt >= 0 ? verseFull.slice(splitAt + 3) : "";
  const verseLines = wrap(verseText, 46, 3);

  // Name panel sits on a soft dark glass layer so text is always readable.
  const nameFont = nameLines.length > 1 ? 74 : 92;

  // satori/resvg (via next/og) uses the supplied font buffer directly, so text
  // renders with real glyphs on minimal Linux hosts with no system fonts.
  const font = Buffer.from(CELEBRATION_FONT_BASE64, "base64");
  const center: CSSProperties = { display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center" };
  const root: CSSProperties = {
    display: "flex", flexDirection: "column", alignItems: "center",
    width: "100%", height: "100%", padding: "54px 56px",
    background: "linear-gradient(135deg, #120e30 0%, #2a2173 52%, #0c3a3a 100%)",
    color: "#ffffff", fontFamily: "Celebration", position: "relative", overflow: "hidden",
  };

  const card = h("div", { style: root },
    // decorative frame + soft orbs
    h("div", { style: { position: "absolute", top: 36, left: 36, right: 36, bottom: 36, border: "3px solid rgba(253,230,138,0.55)", borderRadius: 46 } }),
    h("div", { style: { position: "absolute", top: 36, left: 36, right: 36, bottom: 36, border: "1px solid rgba(255,255,255,0.09)", borderRadius: 34, margin: 16 } }),
    h("div", { style: { position: "absolute", width: 440, height: 440, borderRadius: 220, background: accent, opacity: 0.07, left: -140, top: 750 } }),
    h("div", { style: { position: "absolute", width: 340, height: 340, borderRadius: 170, background: "#ffffff", opacity: 0.05, right: -120, top: -80 } }),

    // church logo badge (falls back to a simple monogram tile)
    logoData
      ? h("div", { style: { ...center, width: 104, height: 104, borderRadius: 26, background: "#ffffff", padding: 10, marginBottom: 22 } },
          h("img", { src: logoData, alt: orgName, style: { width: 84, height: 84, objectFit: "contain" } }))
      : h("div", { style: { ...center, width: 104, height: 104, borderRadius: 52, background: "rgba(255,255,255,0.10)", marginBottom: 22 },
          children: orgName.charAt(0) }),

    h("div", { style: { fontSize: 22, letterSpacing: "9px", color: accentSoft, fontWeight: 700, textAlign: "center" }, children: orgName.toUpperCase() }),

    h("div", { style: { ...center, marginTop: 26, padding: "12px 34px", borderRadius: 26, background: `linear-gradient(90deg, ${accent}, ${accentSoft})`, color: "#1a1330", fontSize: 19, letterSpacing: "2px", fontWeight: 700 }, children: eyebrow }),

    h("div", { style: { fontSize: 52, letterSpacing: "4px", color: "#ffffff", textAlign: "center", marginTop: 18 }, children: headline }),

    // name panel
    h("div", { style: { ...center, width: "100%", marginTop: 30, padding: "34px 40px", borderRadius: 32, background: "rgba(11,16,32,0.55)", border: "1px solid rgba(255,255,255,0.10)" } },
      ...nameLines.map((line) => h("div", { style: { fontSize: nameFont, fontWeight: 700, color: "#ffffff", textAlign: "center", lineHeight: 1.12 }, children: line })),
      h("div", { style: { fontSize: 27, color: accentSoft, fontWeight: 600, textAlign: "center", marginTop: 18 }, children: sub })),

    h("div", { style: { fontSize: 26, fontStyle: "italic", color: "#e8eefc", textAlign: "center", lineHeight: 1.45, marginTop: 54 }, children: verseLines.join(" ") }),
    verseRef ? h("div", { style: { fontSize: 18, color: accentSoft, textAlign: "center", marginTop: 12 }, children: verseRef }) : null,

    h("div", { style: { display: "flex", flex: 1 } }),
    h("div", { style: { width: 260, height: 3, borderRadius: 3, background: `linear-gradient(90deg, ${accentSoft}, ${accent})`, marginBottom: 26 } }),
    h("div", { style: { fontSize: 23, color: "#dbe4f5", textAlign: "center" }, children: signature }),
    h("div", { style: { fontSize: 17, letterSpacing: "5px", color: "#a9b8d6", textAlign: "center", marginTop: 26 }, children: `CELEBRATING TOGETHER · ${displayDateToday(greeting)}` }),
  );

  const response = new ImageResponse(card, {
    width: 1080,
    height: 1080,
    fonts: [{ name: "Celebration", data: font, weight: 400, style: "normal" }],
  });
  return Buffer.from(await response.arrayBuffer());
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
 * `cron` bypasses only the preferred-time guard so the single daily scheduler
 * always delivers; `force` additionally bypasses the enable/config guards.
 */
export async function runCelebrationAutomationForOrg(orgId: string, opts: { force?: boolean; cron?: boolean } = {}) {
  const { org, settings, greeting } = await orgContext(orgId);
  if (!greeting.autoEmail && !opts.force) return { sent: 0, skipped: 0, reason: "auto_email_off" };
  if (!(await emailActive(orgId)) && !opts.force) return { sent: 0, skipped: 0, reason: "email_not_configured" };

  const now = orgNow(org.timezone || ORG_TZ);
  if (!opts.force && !opts.cron && now.timeKey < greeting.sendTime) return { sent: 0, skipped: 0, reason: "before_send_time" };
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
export async function runCelebrationsAutomation(opts: { cron?: boolean } = {}): Promise<{ orgs: number; sent: number; skipped: number }> {
  const orgs = await db.organization.findMany({
    where: { deletedAt: null, status: "active" },
    select: { id: true, settings: true },
  });
  let sent = 0, skipped = 0, touched = 0;
  for (const org of orgs) {
    const cfg = readGreetingSettings(parseSettings(org.settings));
    if (!cfg.autoEmail) continue;
    try {
      const r = await runCelebrationAutomationForOrg(org.id, { cron: opts.cron });
      if (r.sent > 0) touched++;
      sent += r.sent;
      skipped += r.skipped;
    } catch {
      /* one org's failure must not stop the rest */
    }
  }
  return { orgs: touched, sent, skipped };
}
