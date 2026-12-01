import { db } from "@/server/db";
import { can, type SessionUser } from "@/server/permissions";

/**
 * Celebrations service (backend only) — birthdays & wedding anniversaries.
 *
 * REBUILT (2026-11): the previous implementation filtered `birthdate` against
 * absolute calendar dates ("gte this Monday"), which matches only people born
 * in the current year — i.e. celebrations were almost always empty. The fix:
 * month/day (anniversary-style) matching computed against the org timezone,
 * with correct wrap-around across year boundaries (e.g. a week spanning
 * Dec → Jan).
 *
 * Privacy model (mirrors people-serializer.ts):
 *  - directoryPrivacy JSON opt-in: {birthday, anniversary, phone, email} —
 *    missing/false = NOT opted in.
 *  - Members (no people.edit / people.view.own-only) see ONLY opted-in people
 *    and only contact details the person opted into.
 *  - Staff (people.edit holders) ALWAYS see every celebration (pastoral
 *    outreach is the point of this module) — the opt-in gates members only.
 */

export type CelebrationRange = "today" | "week" | "month" | "quarter" | "year" | "all";
export type CelebrationType = "birthday" | "anniversary" | "all";

export interface CelebrationFilters {
  range?: CelebrationRange;
  type?: CelebrationType;
  campusId?: string;
  search?: string;
  includePrivate?: boolean;
  sortBy?: "date" | "name" | "age";
  sortOrder?: "asc" | "desc";
}

export interface CelebrationPerson {
  id: string;
  firstName: string;
  lastName: string;
  preferredName?: string | null;
  photoUrl?: string | null;
  birthdate?: string | null;
  weddingAnniversary?: string | null;
  displayDate: string; // "May 10"
  age?: number | null;
  spouseName?: string | null;
  anniversaryYears?: number | null;
  campusName?: string | null;
  // contact details — only when the person opted in (or viewer is staff)
  email?: string | null;
  phone?: string | null;
  whatsappLink?: string | null;
  daysUntil: number;
  daysUntilDisplay: string;
  isToday: boolean;
  celebrationType: "birthday" | "anniversary";
  /** Calendar year of the next occurrence (for "Nov 18, 2027" clarity). */
  occurrenceYear?: number;
}

export interface CelebrationResult {
  items: CelebrationPerson[]; // unified, upcoming, sorted
  birthdays: CelebrationPerson[];
  anniversaries: CelebrationPerson[];
  /** Occurrences in the last 30 days — proves a just-saved date exists. */
  recent: CelebrationPerson[];
  totalBirthdays: number;
  totalAnniversaries: number;
  total: number;
  stats: { today: number; thisWeek: number; thisMonth: number };
}

// ── month/day helpers (org-timezone aware) ──────────────────────────────────

/** Default matches the rest of the app (people.ts birthday windows). */
const ORG_TZ = process.env.ORG_TIMEZONE?.trim() || "Africa/Lagos";

function partsIn(d: Date, tz: string): { year: number; month: number; day: number } {
  const fmt = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" });
  const [y, m, day] = fmt.format(d).split("-").map(Number);
  return { year: y, month: m, day };
}

/** Sortable month/day index — Feb 29 anchors to Feb 28 in non-leap years. */
function mdIndex(month: number, day: number, isLeapYear: boolean): number {
  const effDay = month === 2 && day === 29 && !isLeapYear ? 28 : day;
  return month * 100 + effDay;
}

interface DayWindow {
  from: number; // inclusive mdIndex
  to: number; // inclusive mdIndex
  wraps: boolean; // true when the window crosses Dec 31 → Jan 1
  todayMd: number;
}

/** Shift a month/day value by whole days using a real date round-trip. */
function shiftMd(md: number, deltaDays: number): number {
  const d = new Date(Date.UTC(2001, Math.floor(md / 100) - 1, md % 100)); // 2001 = non-leap reference
  d.setUTCDate(d.getUTCDate() + deltaDays);
  return mdIndex(d.getUTCMonth() + 1, d.getUTCDate(), true);
}

/** Month/day window for the requested range, computed in the org timezone. */
function rangeWindow(range: CelebrationRange, tz: string): DayWindow {
  const now = partsIn(new Date(), tz);
  const isLeap = (y: number) => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
  const leap = isLeap(now.year);
  const todayMd = mdIndex(now.month, now.day, leap);

  switch (range) {
    case "today":
      return { from: todayMd, to: todayMd, wraps: false, todayMd };
    // ROLLING windows (starting today) — a celebration module is about what's
    // COMING, so "7 days" means today→+6, not the Mon–Sun calendar week.
    case "week": {
      const to = shiftMd(todayMd, 6);
      return { from: todayMd, to, wraps: to < todayMd, todayMd };
    }
    case "month": {
      const to = shiftMd(todayMd, 29);
      return { from: todayMd, to, wraps: to < todayMd, todayMd };
    }
    case "quarter": {
      const to = shiftMd(todayMd, 89);
      return { from: todayMd, to, wraps: to < todayMd, todayMd };
    }
    case "year":
    case "all": {
      const to = shiftMd(todayMd, 364);
      return { from: todayMd, to, wraps: to < todayMd, todayMd };
    }
  }
}

function inWindow(md: number, w: DayWindow): boolean {
  if (w.wraps) return md >= w.from || md <= w.to;
  return md >= w.from && md <= w.to;
}

/** Whole days until the next occurrence of this month/day (0 = today). */
function daysUntilMd(md: number, todayMd: number, tz: string): number {
  // Build absolute dates for the current org-date year; roll forward when past.
  const now = partsIn(new Date(), tz);
  const mk = (mdv: number, year: number) => new Date(Date.UTC(year, Math.floor(mdv / 100) - 1, mdv % 100));
  let target = mk(md, now.year);
  const today = mk(todayMd, now.year);
  if (target.getTime() < today.getTime()) target = mk(md, now.year + 1);
  return Math.round((target.getTime() - today.getTime()) / 86400_000);
}

/** Whole days since the MOST RECENT occurrence (0 = today, negative = past). */
function daysSinceMd(md: number, todayMd: number, tz: string): number {
  const now = partsIn(new Date(), tz);
  const mk = (mdv: number, year: number) => new Date(Date.UTC(year, Math.floor(mdv / 100) - 1, mdv % 100));
  let target = mk(md, now.year);
  const today = mk(todayMd, now.year);
  if (target.getTime() > today.getTime()) target = mk(md, now.year - 1);
  return Math.round((target.getTime() - today.getTime()) / 86400_000); // ≤ 0
}

/** Calendar year of the next occurrence of a month/day. */
function nextOccurrenceYear(md: number, todayMd: number, tz: string): number {
  const now = partsIn(new Date(), tz);
  return md < todayMd ? now.year + 1 : now.year;
}

function displayDate(md: number): string {
  const d = new Date(Date.UTC(2001, Math.floor(md / 100) - 1, md % 100)); // non-leap reference year
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
}

function daysUntilDisplay(days: number): string {
  if (days === 0) return "Today 🎉";
  if (days === 1) return "Tomorrow";
  if (days < 7) return `In ${days} days`;
  if (days < 14) return "Next week";
  return `In ${days} days`;
}

function calculateAge(birthdate: Date | null, tz: string): number | null {
  if (!birthdate) return null;
  const now = partsIn(new Date(), tz);
  const b = partsIn(new Date(birthdate), tz);
  let age = now.year - b.year;
  if (mdIndex(now.month, now.day, true) < mdIndex(b.month, b.day, true)) age--;
  return age >= 0 ? age : null;
}

function parsePrivacy(raw: string | null): Record<string, boolean> {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? (parsed as Record<string, boolean>) : {};
  } catch {
    return {};
  }
}

function waLink(phoneE164: string | null, phone: string | null): string | null {
  const digits = (phoneE164 || (phone ?? "")).replace(/\D/g, "");
  return digits ? `https://wa.me/${digits}` : null;
}

/** is the viewer staff (may bypass directory opt-in)? mirrors people.ts tiering */
function isStaffViewer(user: SessionUser): boolean {
  return can(user, "people.edit") || can(user, "care.view") || can(user, "people.notes.view");
}

/** Unified row shape built from a raw person + which date matched. */
interface RawPerson {
  id: string;
  firstName: string;
  lastName: string;
  preferredName: string | null;
  photoUrl: string | null;
  birthdate: Date | null;
  weddingAnniversary: Date | null;
  phone: string | null;
  phoneE164: string | null;
  email: string | null;
  directoryPrivacy: string | null;
  homeCampusId: string | null;
  homeCampus: { name: string | null } | null;
  relationshipsTo?: Array<{ toPerson: { firstName: string; lastName: string } | null }>;
}

function buildRow(
  p: RawPerson,
  kind: "birthday" | "anniversary",
  w: DayWindow,
  tz: string,
  staff: boolean,
  /** true when matching a PAST window (recently celebrated). */
  past = false,
): CelebrationPerson | null {
  const privacy = parsePrivacy(p.directoryPrivacy);
  const sourceDate = kind === "birthday" ? p.birthdate : p.weddingAnniversary;
  if (!sourceDate) return null;

  // ── privacy gate ──
  // Staff (people.edit) always see every celebration — pastoral outreach is
  // the point of this module. Members only see people who opted in.
  const optedIn = kind === "birthday" ? privacy.birthday === true : privacy.anniversary === true;
  if (!optedIn && !staff) return null;
  const contactAllowed = staff || privacy.phone === true || privacy.email === true;

  const src = partsIn(new Date(sourceDate), tz);
  const md = mdIndex(src.month, src.day, true); // treat Feb 29 as Feb 28 for matching
  if (!inWindow(md, w)) return null;

  const days = past ? daysSinceMd(md, w.todayMd, tz) : daysUntilMd(md, w.todayMd, tz);
  const age = kind === "birthday" ? calculateAge(p.birthdate, tz) : null;
  const spouse = p.relationshipsTo?.[0]?.toPerson
    ? `${p.relationshipsTo[0].toPerson.firstName} ${p.relationshipsTo[0].toPerson.lastName}`.trim()
    : null;
  const anniversaryYears =
    kind === "anniversary"
      ? Math.max(0, partsIn(new Date(), tz).year - partsIn(new Date(p.weddingAnniversary!), tz).year)
      : null;

  return {
    id: p.id,
    firstName: p.firstName,
    lastName: p.lastName,
    preferredName: p.preferredName,
    photoUrl: p.photoUrl,
    birthdate: kind === "birthday" ? (p.birthdate?.toISOString() ?? null) : null,
    weddingAnniversary: kind === "anniversary" ? (p.weddingAnniversary?.toISOString() ?? null) : null,
    displayDate: displayDate(md),
    age,
    spouseName: kind === "anniversary" ? spouse : null,
    anniversaryYears,
    campusName: p.homeCampus?.name ?? null,
    // contact details ONLY when the person opted in (staff always see them)
    email: contactAllowed ? p.email : null,
    phone: contactAllowed ? p.phone : null,
    whatsappLink: contactAllowed ? waLink(p.phoneE164, p.phone) : null,
    daysUntil: days,
    daysUntilDisplay: daysUntilDisplay(days),
    isToday: days === 0,
    celebrationType: kind,
    occurrenceYear: past ? undefined : nextOccurrenceYear(md, w.todayMd, tz),
  };
}

const SELECT = {
  id: true,
  firstName: true,
  lastName: true,
  preferredName: true,
  photoUrl: true,
  birthdate: true,
  weddingAnniversary: true,
  phone: true,
  phoneE164: true,
  email: true,
  directoryPrivacy: true,
  homeCampusId: true,
} as const;

/** Campus names resolved in one batch — Person stores only homeCampusId. */
async function campusNameMap(orgId: string, campusIds: (string | null)[]): Promise<Map<string, string>> {
  const ids = [...new Set(campusIds.filter((v): v is string => !!v))];
  if (!ids.length) return new Map();
  const campuses = await db.campus.findMany({ where: { orgId, id: { in: ids } }, select: { id: true, name: true } });
  return new Map(campuses.map((c) => [c.id, c.name]));
}

/** Attach resolved campus names to raw person rows. */
function withCampus<T extends { homeCampusId: string | null }>(rows: T[], names: Map<string, string>): (T & { homeCampus: { name: string | null } | null })[] {
  return rows.map((r) => ({ ...r, homeCampus: r.homeCampusId ? { name: names.get(r.homeCampusId) ?? null } : null }));
}

/**
 * The celebration list — unified, day-window correct, privacy-scoped.
 * Query pulls all live people with either date set (bounded), then the
 * month/day windowing + privacy + sorting happen here. This is the ONLY
 * correct way to do anniversary-style matching in Prisma without raw SQL.
 */
export async function listCelebrations(user: SessionUser, filters: CelebrationFilters = {}): Promise<CelebrationResult> {
  const {
    range = "week",
    type = "all",
    campusId,
    search,
    sortBy = "date",
    sortOrder = "asc",
  } = filters;

  const tz = ORG_TZ;
  const w = rangeWindow(range, tz);
  const staff = isStaffViewer(user); // staff always see celebrations — the opt-in gates members only

  const where = {
    orgId: user.orgId,
    deletedAt: null,
    status: "active" as const, // archived/deceased are never celebrated
    OR: [{ birthdate: { not: null } }, { weddingAnniversary: { not: null } }],
    ...(campusId ? { homeCampusId: campusId } : {}),
    ...(search?.trim()
      ? {
          OR: [
            { firstName: { contains: search.trim(), mode: "insensitive" as const } },
            { lastName: { contains: search.trim(), mode: "insensitive" as const } },
            { preferredName: { contains: search.trim(), mode: "insensitive" as const } },
          ],
        }
      : {}),
  };

  const people = await db.person.findMany({
    where,
    select: {
      ...SELECT,
      relationshipsTo: {
        where: { type: "spouse" },
        select: { toPerson: { select: { firstName: true, lastName: true } } },
      },
    },
    orderBy: [{ lastName: "asc" }, { firstName: "asc" }],
    take: 10_000, // hard cap — a church roster, not an export
  });
  const campuses = await campusNameMap(user.orgId, people.map((p) => p.homeCampusId));
  const peopleWithCampus = withCampus(people, campuses);

  const wantB = type === "all" || type === "birthday";
  const wantA = type === "all" || type === "anniversary";

  const rows: CelebrationPerson[] = [];
  for (const p of peopleWithCampus) {
    if (wantB && p.birthdate) {
      const row = buildRow(p, "birthday", w, tz, staff);
      if (row) rows.push(row);
    }
    if (wantA && p.weddingAnniversary) {
      const row = buildRow(p, "anniversary", w, tz, staff);
      if (row) rows.push(row);
    }
  }

  // ── recently celebrated (last 30 days) ──
  // Ensures a date just saved in the profile is visibly reflected here even
  // when the occurrence already passed (e.g. an anniversary set mid-year).
  const recentFrom = shiftMd(w.todayMd, -30);
  const recentTo = shiftMd(w.todayMd, -1);
  const recentWindow: DayWindow = {
    from: recentFrom,
    to: recentTo,
    wraps: recentTo < recentFrom,
    todayMd: w.todayMd,
  };
  const recent: CelebrationPerson[] = [];
  for (const p of peopleWithCampus) {
    if (wantB && p.birthdate) {
      const row = buildRow(p, "birthday", recentWindow, tz, staff, true);
      if (row) recent.push(row);
    }
    if (wantA && p.weddingAnniversary) {
      const row = buildRow(p, "anniversary", recentWindow, tz, staff, true);
      if (row) recent.push(row);
    }
  }
  recent.sort((a, b) => b.daysUntil - a.daysUntil); // most recent first (-1 before -12)

  // ── sorting — "date" = days until (soonest first), NOT birth year ──
  const dir = sortOrder === "desc" ? -1 : 1;
  rows.sort((a, b) => {
    switch (sortBy) {
      case "name":
        return dir * `${a.lastName} ${a.firstName}`.localeCompare(`${b.lastName} ${b.firstName}`);
      case "age":
        return dir * ((a.age ?? 999) - (b.age ?? 999));
      default:
        return dir * (a.daysUntil - b.daysUntil);
    }
  });

  const birthdays = rows.filter((r) => r.celebrationType === "birthday");
  const anniversaries = rows.filter((r) => r.celebrationType === "anniversary");

  // Stats across the natural windows (today / this week / this month) —
  // computed over ALL privacy-visible people, independent of the active
  // range filter so the header tiles stay meaningful in any view.
  const weekWindow = rangeWindow("week", tz);
  const monthWindow = rangeWindow("month", tz);
  const mdOf = (src: Date | null | undefined): number | null => {
    if (!src) return null;
    const parts = partsIn(new Date(src), tz);
    return mdIndex(parts.month, parts.day, true); // Feb 29 → Feb 28 matching
  };
  const statCount = (win: DayWindow, kind: "birthday" | "anniversary" | "all"): number => {
    let n = 0;
    for (const p of peopleWithCampus) {
      const dateOfKind = (k: "birthday" | "anniversary"): Date | null =>
        k === "birthday" ? p.birthdate : p.weddingAnniversary;
      const kinds: ("birthday" | "anniversary")[] =
        kind === "all" ? (["birthday", "anniversary"] as const).filter((k) => dateOfKind(k)) as ("birthday" | "anniversary")[] : [kind];
      for (const k of kinds) {
        const privacy = parsePrivacy(p.directoryPrivacy);
        const optedIn = k === "birthday" ? privacy.birthday === true : privacy.anniversary === true;
        if (!optedIn && !staff) continue;
        const md = mdOf(dateOfKind(k));
        if (md !== null && inWindow(md, win)) {
          n++;
          break; // one celebration per person per window
        }
      }
    }
    return n;
  };

  return {
    items: rows,
    birthdays,
    anniversaries,
    recent,
    totalBirthdays: birthdays.length,
    totalAnniversaries: anniversaries.length,
    total: rows.length,
    stats: {
      today: statCount({ from: w.todayMd, to: w.todayMd, wraps: false, todayMd: w.todayMd }, "all"),
      thisWeek: statCount(weekWindow, "all"),
      thisMonth: statCount(monthWindow, "all"),
    },
  };
}

/**
 * Upcoming celebrations — dashboard/widget feed. Days-until based (0..days),
 * month/day correct, privacy-scoped the same way as the list.
 */
export async function getUpcomingCelebrations(
  user: SessionUser,
  days = 30,
  includePrivate = false,
): Promise<{ birthdays: CelebrationPerson[]; anniversaries: CelebrationPerson[] }> {
  const tz = ORG_TZ;
  const now = partsIn(new Date(), tz);
  const isLeap = (y: number) => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
  const todayMd = mdIndex(now.month, now.day, isLeap(now.year));
  const staff = isStaffViewer(user); // staff always see celebrations

  const people = await db.person.findMany({
    where: {
      orgId: user.orgId,
      deletedAt: null,
      status: "active",
      OR: [{ birthdate: { not: null } }, { weddingAnniversary: { not: null } }],
    },
    select: {
      ...SELECT,
      relationshipsTo: {
        where: { type: "spouse" },
        select: { toPerson: { select: { firstName: true, lastName: true } } },
      },
    },
    orderBy: [{ lastName: "asc" }, { firstName: "asc" }],
    take: 10_000,
  });
  const campuses = await campusNameMap(user.orgId, people.map((p) => p.homeCampusId));
  const peopleWithCampus = withCampus(people, campuses);

  const within = (row: CelebrationPerson) => row.daysUntil >= 0 && row.daysUntil <= days;

  const birthdays: CelebrationPerson[] = [];
  const anniversaries: CelebrationPerson[] = [];
  for (const p of peopleWithCampus) {
    if (p.birthdate) {
      const row = buildRow(p, "birthday", { from: 101, to: 1231, wraps: false, todayMd }, tz, staff);
      if (row && within(row)) birthdays.push(row);
    }
    if (p.weddingAnniversary) {
      const row = buildRow(p, "anniversary", { from: 101, to: 1231, wraps: false, todayMd }, tz, staff);
      if (row && within(row)) anniversaries.push(row);
    }
  }

  birthdays.sort((a, b) => a.daysUntil - b.daysUntil);
  anniversaries.sort((a, b) => a.daysUntil - b.daysUntil);
  return { birthdays, anniversaries };
}

/** Export — staff-only data dump for the requested range (CSV built client-side). */
export async function exportCelebrations(user: SessionUser, range: CelebrationRange = "year", includePrivate = false) {
  const result = await listCelebrations(user, { range, type: "all", includePrivate });
  return { birthdays: result.birthdays, anniversaries: result.anniversaries };
}
