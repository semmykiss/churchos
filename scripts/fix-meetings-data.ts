/* One-off: heal stale meeting state and backfill participant display names. */
import { db } from "../src/server/db";
import { sweepStaleMeetings } from "../src/server/services/meetings";

async function main() {
  const org = await db.organization.findFirst({ select: { id: true, name: true } });
  if (!org) throw new Error("No organization");

  const completed = await sweepStaleMeetings(org.id);
  console.log(`auto-completed stale meetings: ${completed}`);

  const nameless = await db.meetingParticipant.findMany({
    where: { orgId: org.id, name: null, personId: { not: null } },
    select: { id: true, personId: true },
  });
  let backfilled = 0;
  for (const p of nameless) {
    const person = await db.person.findFirst({
      where: { id: p.personId!, orgId: org.id },
      select: { firstName: true, lastName: true },
    });
    if (!person) continue;
    await db.meetingParticipant.update({
      where: { id: p.id },
      data: { name: `${person.firstName} ${person.lastName}`.trim() },
    });
    backfilled++;
  }
  console.log(`backfilled participant names: ${backfilled}`);

  const meetings = await db.meeting.findMany({
    where: { orgId: org.id },
    include: { participants: true },
    orderBy: { scheduledAt: "desc" },
  });
  for (const m of meetings) {
    console.log(`- ${m.title} [${m.status}] ${m.scheduledAt.toISOString()} (${m.durationMins}m) participants:`, m.participants.map((p) => `${p.name ?? "?"}(${p.role}/${p.status})`).join(", "));
  }
  await db.$disconnect();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
