/* Verify celebration service output against live data. */
import { listCelebrations, getUpcomingCelebrations } from "@/server/services/celebration";
import type { SessionUser } from "@/server/permissions";

const user: SessionUser = {
  sessionId: "test",
  userId: "test",
  membershipId: "test",
  orgId: "cmw72s78n0000qwq4mywxgg7w",
  orgName: "Grace Chapel",
  campusId: null,
  campusName: null,
  email: "test@test.dev",
  name: "Test Staff",
  personId: null,
  roleKeys: [],
  roleNames: [],
  permissions: ["celebrations.view", "people.edit"],
  moduleAccess: {},
  amr: "pwd",
};

async function main() {
  for (const range of ["today", "week", "month", "quarter", "year"] as const) {
    const r = await listCelebrations(user, { range, type: "all", includePrivate: true });
    console.log(`range=${range}: total=${r.total} b=${r.totalBirthdays} a=${r.totalAnniversaries}`);
    for (const i of r.items.slice(0, 8)) {
      console.log(`   ${i.celebrationType} ${i.firstName} ${i.lastName} ${i.displayDate} daysUntil=${i.daysUntil} campus=${i.campusName ?? "-"}`);
    }
    console.log(`   stats`, r.stats);
  }
  const up = await getUpcomingCelebrations(user, 30, true);
  console.log("upcoming(30):", up.birthdays.length, "birthdays,", up.anniversaries.length, "anniversaries");
  for (const a of up.anniversaries) console.log("   -", a.firstName, a.lastName, a.displayDate, a.daysUntil);
  const m = await listCelebrations(user, { range: "month", type: "all" });
  console.log("recent(30d):", m.recent.length);
  for (const r of m.recent) console.log("   *", r.celebrationType, r.firstName, r.lastName, r.displayDate, "daysUntil=", r.daysUntil);
}

main().catch((e) => { console.error(e); process.exit(1); });
