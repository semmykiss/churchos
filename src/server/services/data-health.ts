import { db } from "@/server/db";
import type { SessionUser } from "@/server/permissions";

/**
 * Data health report (backend only) — the "is our membership database clean?"
 * dashboard that feeds Care follow-ups and WhatsApp broadcasts:
 *   • duplicate people (exact email/phone matches + name collisions)
 *   • missing contact details (no email/phone, unparseable phone)
 *   • birthdays this week
 *   • wedding anniversaries this week (with spouse names)
 *
 * Mirrors resolveAudience's exclusion rules: deleted, archived and deceased
 * people never appear; every person row is real member data.
 */

const ALIVE_BASE = { deletedAt: null, status: { notIn: ["archived", "deceased"] as string[] } };

const PERSON_SELECT = {
  id: true,
  firstName: true,
  lastName: true,
  email: true,
  phone: true,
  phoneE164: true,
  whatsappE164: true,
  birthdate: true,
  birthdateYearKnown: true,
  weddingAnniversary: true,
  lifecycleStage: true,
  status: true,
  createdAt: true,
} as const;

type PersonRow = {
  id: string;
  firstName: string;
  lastName: string;
  email: string | null;
  phone: string | null;
  phoneE164: string | null;
  whatsappE164: string | null;
  birthdate: Date | null;
  birthdateYearKnown: boolean;
  weddingAnniversary: Date | null;
  lifecycleStage: string | null;
  status: string;
  createdAt: Date;
};

function nameOf(p: PersonRow): string {
  return `${p.firstName} ${p.lastName}`.trim();
}

function digitsOf(phone: string | null): string {
  return (phone ?? "").replace(/\D/g, "");
}

function cap<T>(rows: T[], n: number): T[] {
  return rows.length > n ? rows.slice(0, n) : rows;
}

const LIST_CAP = 50;

/* ───────────────────────────── duplicates ───────────────────────────── */

export interface DuplicateGroupDTO {
  kind: "email" | "phone" | "name";
  value: string; // the shared email / phone / name
  people: Array<{ id: string; name: string; phone: string | null; email: string | null; lifecycleStage: string | null }>;
}

function personRef(p: PersonRow) {
  return { id: p.id, name: nameOf(p), phone: p.phone, email: p.email, lifecycleStage: p.lifecycleStage };
}

/**
 * Batch duplicate detection. `checkDuplicates` (people.ts) is the pairwise
 * engine used by create/import; this is the org-wide sweep:
 *  • exact — same email (case-insensitive) or same phone (E.164, else digits)
 *  • name — same full name (case/spacing-insensitive) or first/last transposed
 */
async function duplicateGroups(orgId: string): Promise<DuplicateGroupDTO[]> {
  const people = (await db.person.findMany({
    where: { orgId, ...ALIVE_BASE },
    select: PERSON_SELECT,
    orderBy: { createdAt: "asc" },
  })) as PersonRow[];

  const groups: DuplicateGroupDTO[] = [];

  // exact: email
  const byEmail = new Map<string, PersonRow[]>();
  for (const p of people) {
    const email = p.email?.trim().toLowerCase();
    if (!email) continue;
    const list = byEmail.get(email) ?? [];
    list.push(p);
    byEmail.set(email, list);
  }
  for (const [email, list] of byEmail) {
    if (list.length > 1) groups.push({ kind: "email", value: email, people: list.map(personRef) });
  }

  // exact: phone — prefer the normalized E.164, fall back to digits of the raw phone
  const byPhone = new Map<string, PersonRow[]>();
  for (const p of people) {
    const key = p.phoneE164 ?? (digitsOf(p.phone).length >= 7 ? digitsOf(p.phone) : "");
    if (!key) continue;
    const list = byPhone.get(key) ?? [];
    list.push(p);
    byPhone.set(key, list);
  }
  for (const [phone, list] of byPhone) {
    if (list.length > 1) groups.push({ kind: "phone", value: phone, people: list.map(personRef) });
  }

  // name collisions — same full name, or transposed first/last (John Ade ↔ Ade John)
  const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, " ");
  const byFullName = new Map<string, PersonRow[]>();
  for (const p of people) {
    const full = `${norm(p.firstName)} ${norm(p.lastName)}`;
    if (!norm(p.firstName) || !norm(p.lastName)) continue;
    const list = byFullName.get(full) ?? [];
    list.push(p);
    byFullName.set(full, list);
  }
  for (const [full, list] of byFullName) {
    if (list.length > 1) groups.push({ kind: "name", value: full, people: list.map(personRef) });
  }
  for (const a of people) {
    const fa = norm(a.firstName);
    const la = norm(a.lastName);
    if (!fa || !la || fa === la) continue;
    const transposed = byFullName.get(`${la} ${fa}`);
    if (!transposed) continue;
    for (const b of transposed) {
      if (b.id === a.id) continue;
      // stable pair order so A↔B appears once
      const [x, y] = a.createdAt <= b.createdAt ? [a, b] : [b, a];
      groups.push({ kind: "name", value: `${nameOf(x)} ↔ ${nameOf(y)} (swapped)`, people: [personRef(x), personRef(y)] });
    }
  }

  return groups;
}

/* ───────────────────────────── missing contact details ───────────────────────────── */

export interface MissingContactSummary {
  noEmail: number;
  noPhone: number;
  noEmailNoPhone: number;
  unparseablePhone: number;
  sampleNoEmailNoPhone: Array<{ id: string; name: string; lifecycleStage: string | null }>;
  sampleUnparseablePhone: Array<{ id: string; name: string; phone: string | null }>;
}

function missingContactSummary(people: PersonRow[]): MissingContactSummary {
  const noEmail = (p: PersonRow) => !p.email?.trim();
  const noPhone = (p: PersonRow) => !p.phone?.trim();
  const unparseable = (p: PersonRow) => !!p.phone?.trim() && !p.phoneE164;

  const both = people.filter((p) => noEmail(p) && noPhone(p));
  const badPhone = people.filter(unparseable);
  return {
    noEmail: people.filter(noEmail).length,
    noPhone: people.filter(noPhone).length,
    noEmailNoPhone: both.length,
    unparseablePhone: badPhone.length,
    sampleNoEmailNoPhone: cap(both, LIST_CAP).map((p) => ({ id: p.id, name: nameOf(p), lifecycleStage: p.lifecycleStage })),
    sampleUnparseablePhone: cap(badPhone, LIST_CAP).map((p) => ({ id: p.id, name: nameOf(p), phone: p.phone })),
  };
}

/* ───────────────────────────── birthdays & anniversaries ───────────────────────────── */

/**
 * The [start, start+days] window by month/day (any year) — handles the Dec→Jan
 * wrap. Anchor-year birthdays (birthdateYearKnown=false, stored as 1904) match
 * the same way; the year is simply not shown.
 */
function matchesWindow(date: Date, start: Date, days: number): boolean {
  const dayMs = 86_400_000;
  for (let i = 0; i <= days; i++) {
    const d = new Date(start.getTime() + i * dayMs);
    if (d.getMonth() === date.getMonth() && d.getDate() === date.getDate()) return true;
  }
  return false;
}

export interface BirthdayRow {
  id: string;
  name: string;
  birthdate: string; // ISO
  dayLabel: string; // e.g. "Tue, Nov 10"
  ageTurning: number | null; // null when the birth year is unknown
  phone: string | null;
  whatsappE164: string | null;
  email: string | null;
  lifecycleStage: string | null;
}

export interface AnniversaryRow {
  id: string;
  name: string;
  spouseName: string | null;
  weddingAnniversary: string; // ISO
  dayLabel: string;
  yearsMarried: number | null;
  phone: string | null;
  whatsappE164: string | null;
  email: string | null;
}

const WEEK_DAYS = 7;

export async function dataHealthReport(user: SessionUser) {
  const orgId = user.orgId;
  const people = (await db.person.findMany({
    where: { orgId, ...ALIVE_BASE },
    select: PERSON_SELECT,
    orderBy: [{ firstName: "asc" }],
  })) as PersonRow[];

  const groups = await duplicateGroups(orgId);
  const missing = missingContactSummary(people);

  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const dayMs = 86_400_000;

  // birthdays this week — soonest first
  const birthdayRows: BirthdayRow[] = people
    .filter((p) => p.birthdate && matchesWindow(p.birthdate, today, WEEK_DAYS))
    .map((p) => {
      const b = p.birthdate!;
      // the occurrence inside the window (handles the wrap: the birthday may be next year)
      let next = new Date(today.getFullYear(), b.getMonth(), b.getDate());
      if (next.getTime() < today.getTime()) next = new Date(today.getFullYear() + 1, b.getMonth(), b.getDate());
      const turn = p.birthdateYearKnown ? next.getFullYear() - b.getFullYear() : null;
      return {
        id: p.id,
        name: nameOf(p),
        birthdate: b.toISOString(),
        dayLabel: next.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" }),
        ageTurning: turn,
        phone: p.phone,
        whatsappE164: p.whatsappE164 ?? p.phoneE164,
        email: p.email,
        lifecycleStage: p.lifecycleStage,
      };
    })
    .sort((a, b) => new Date(a.birthdate).getMonth() - new Date(b.birthdate).getMonth());

  // anniversaries this week — with the spouse's name (PersonRelationship type "spouse")
  const anniversaryPeople = people.filter((p) => p.weddingAnniversary && matchesWindow(p.weddingAnniversary, today, WEEK_DAYS));
  const spouseLinks = anniversaryPeople.length
    ? await db.personRelationship.findMany({
        where: { orgId, type: "spouse", fromPersonId: { in: anniversaryPeople.map((p) => p.id) } },
        select: { fromPersonId: true, toPersonId: true, toPerson: { select: { firstName: true, lastName: true } } },
      })
    : [];
  const spouseByPerson = new Map(spouseLinks.map((l) => [l.fromPersonId, `${l.toPerson.firstName} ${l.toPerson.lastName}`.trim()]));

  const anniversaryRows: AnniversaryRow[] = anniversaryPeople
    .map((p) => {
      const w = p.weddingAnniversary!;
      let next = new Date(today.getFullYear(), w.getMonth(), w.getDate());
      if (next.getTime() < today.getTime()) next = new Date(today.getFullYear() + 1, w.getMonth(), w.getDate());
      const years = next.getFullYear() - w.getFullYear();
      return {
        id: p.id,
        name: nameOf(p),
        spouseName: spouseByPerson.get(p.id) ?? null,
        weddingAnniversary: w.toISOString(),
        dayLabel: next.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" }),
        yearsMarried: years > 0 ? years : null,
        phone: p.phone,
        whatsappE164: p.whatsappE164 ?? p.phoneE164,
        email: p.email,
      };
    })
    .sort((a, b) => a.dayLabel.localeCompare(b.dayLabel));

  return {
    generatedAt: now.toISOString(),
    summary: {
      duplicateGroups: groups.length,
      noEmailNoPhone: missing.noEmailNoPhone,
      birthdays: birthdayRows.length,
      anniversaries: anniversaryRows.length,
    },
    duplicates: groups,
    missing,
    birthdays: birthdayRows,
    anniversaries: anniversaryRows,
  };
}
