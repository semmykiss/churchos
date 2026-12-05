import { db } from "@/server/db";
import { can, type SessionUser } from "@/server/permissions";
import { visibleWhere } from "@/server/services/documents/access";
import { buildViewerScope, serializePersonCore } from "@/server/services/people-serializer";

/**
 * Universal search (⌘K records) — permission-scoped, tenant-scoped, cheap.
 *
 * Every entity type is gated behind the SAME permission the module nav uses,
 * so the palette can never surface a record the user couldn't open. Results
 * are capped per entity (the palette is an entry point, not a list page).
 * Deep links: each hit carries the nav module key; People hits additionally
 * carry a personId for the `chms:person:open` deep-link event.
 *
 * Not searched here (deliberate): care cases (confidentiality tiers need the
 * care service's viewer scoping), messages (consent-cascade noise), accounting
 * journals (needs its own permission surface). These can join incrementally.
 */

export type SearchEntityType = "person" | "group" | "event" | "meeting" | "document" | "gift";

export interface SearchHit {
  type: SearchEntityType;
  id: string;
  title: string;
  subtitle: string | null;
  /** Nav module key the palette navigates to. */
  module: string;
  /** Set for person hits — palette dispatches `chms:person:open`. */
  personId?: string;
}

const PER_TYPE = 4;

/** SQLite has no case-insensitive `contains` — match the needle in both the
 *  typed case and lowercase (mirrors the groups service's lowercasing). */
function nameOr(name: string, needle: string) {
  return [{ [name]: { contains: needle } }, { [name]: { contains: needle.toLowerCase() } }];
}

export async function globalSearch(user: SessionUser, rawQuery: string): Promise<SearchHit[]> {
  const q = rawQuery.trim();
  if (q.length < 2) return [];
  const orgId = user.orgId;

  const [people, groups, events, meetings, documents, gifts] = await Promise.all([
    // People — directory records (archived/deceased excluded).
    can(user, "people.view")
      ? db.person.findMany({
          where: {
            orgId,
            status: { notIn: ["archived", "deceased"] },
            OR: [
              ...nameOr("firstName", q),
              ...nameOr("lastName", q),
              ...nameOr("preferredName", q),
              { email: { contains: q.toLowerCase() } },
            ],
          },
          select: {
            id: true, firstName: true, lastName: true, preferredName: true,
            email: true, lifecycleStage: true, phone: true, birthdate: true,
            gender: true, status: true, membershipStatus: true, photoUrl: true,
            firstVisitAt: true, lastActivityAt: true, directoryPrivacy: true,
            householdLinks: { where: { endedAt: null }, select: { householdId: true } },
          },
          take: PER_TYPE + 2,
          orderBy: { firstName: "asc" },
        })
      : Promise.resolve([]),

    // Groups — confidential groups stay out of search entirely.
    can(user, "groups.view")
      ? db.group.findMany({
          where: {
            orgId,
            deletedAt: null,
            isConfidential: false,
            OR: [...nameOr("name", q)],
          },
          select: { id: true, name: true, type: true, locationText: true },
          take: PER_TYPE,
          orderBy: { name: "asc" },
        })
      : Promise.resolve([]),

    // Events — scheduled/completed, most recent first.
    can(user, "events.view")
      ? db.event.findMany({
          where: { orgId, status: { not: "cancelled" }, OR: [...nameOr("name", q)] },
          select: { id: true, name: true, startsAt: true, kind: true },
          take: PER_TYPE,
          orderBy: { startsAt: "desc" },
        })
      : Promise.resolve([]),

    // Meetings.
    can(user, "meetings.view")
      ? db.meeting.findMany({
          where: { orgId, status: { not: "cancelled" }, OR: [...nameOr("title", q)] },
          select: { id: true, title: true, scheduledAt: true, category: true },
          take: PER_TYPE,
          orderBy: { scheduledAt: "desc" },
        })
      : Promise.resolve([]),

    // Documents — reuse the DMS visibility where-clause (ladder + ACLs +
    // deny rules + draft gating), so search shows exactly what the library shows.
    can(user, "documents.view")
      ? (async () => {
          const base: Parameters<typeof visibleWhere>[2] = [{ OR: [...nameOr("title", q)] }];
          const where = await visibleWhere(user, {}, base);
          return db.document.findMany({
            where,
            select: { id: true, title: true, category: true, updatedAt: true },
            take: PER_TYPE,
            orderBy: { updatedAt: "desc" },
          });
        })()
      : Promise.resolve([]),

    // Gifts — finance/giving-office only (amounts are sensitive).
    can(user, "giving.view.all")
      ? db.donation.findMany({
          where: {
            orgId,
            status: { notIn: ["reversed", "refunded", "failed"] },
            OR: [
              ...nameOr("checkNumber", q),
              { memo: { contains: q } },
              { person: { is: { OR: [...nameOr("firstName", q), ...nameOr("lastName", q)] } } },
            ],
          },
          select: {
            id: true, amountCents: true, receivedOn: true, method: true,
            person: { select: { firstName: true, lastName: true } },
          },
          take: PER_TYPE,
          orderBy: { receivedOn: "desc" },
        })
      : Promise.resolve([]),
  ]);

  const hits: SearchHit[] = [];
  // Search subtitles follow the same directory privacy as the People module —
  // universal search and Shepherd's workspace search are not a back door.
  const viewer = people.length ? await buildViewerScope(user) : null;

  for (const p of people) {
    const safe = viewer ? serializePersonCore(viewer, {
      ...p,
      householdLinks: p.householdLinks.map((h) => ({ role: "member", household: { id: h.householdId, name: "" } })),
    }) : null;
    hits.push({
      type: "person",
      id: p.id,
      personId: p.id,
      title: [p.firstName, p.lastName].filter(Boolean).join(" "),
      subtitle: safe?.email ?? p.lifecycleStage,
      module: "people",
    });
  }
  for (const g of groups) {
    hits.push({ type: "group", id: g.id, title: g.name, subtitle: g.type.replaceAll("_", " "), module: "groups" });
  }
  for (const e of events) {
    hits.push({
      type: "event",
      id: e.id,
      title: e.name,
      subtitle: new Date(e.startsAt).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }),
      module: "events",
    });
  }
  for (const m of meetings) {
    hits.push({
      type: "meeting",
      id: m.id,
      title: m.title,
      subtitle: new Date(m.scheduledAt).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }),
      module: "meetings",
    });
  }
  for (const d of documents) {
    hits.push({ type: "document", id: d.id, title: d.title, subtitle: d.category, module: "documents" });
  }
  for (const g of gifts) {
    const donor = g.person ? [g.person.firstName, g.person.lastName].filter(Boolean).join(" ") : null;
    hits.push({
      type: "gift",
      id: g.id,
      title: donor ?? "Gift",
      subtitle: `₦${(g.amountCents / 100).toLocaleString("en-NG")} · ${new Date(g.receivedOn).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })}`,
      module: "giving",
    });
  }

  return hits;
}
