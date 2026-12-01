/* Coverage check: what data exists per module after the reduction. */
import { db } from "../src/server/db";

async function main() {
  const org = await db.organization.findFirst({ select: { id: true } });
  const orgId = org!.id;
  const c = async (label: string, n: number) => console.log(`${label}: ${n}`);
  c("people", await db.person.count({ where: { orgId, deletedAt: null } }));
  c("households", await db.household.count({ where: { orgId } }));
  c("groups", await db.group.count({ where: { orgId } }));
  c("groupMembers", await db.groupMember.count({ where: { orgId } }));
  c("donations", await db.donation.count({ where: { orgId } }));
  c("donationSplits", await db.donationSplit.count({ where: { donation: { orgId } } }));
  c("pledges", await db.pledge.count({ where: { orgId } }));
  c("batches", await db.batch.count({ where: { orgId } }));
  c("funds", await db.fund.count({ where: { orgId } }));
  c("events", await db.event.count({ where: { orgId } }));
  c("attendance", await db.attendanceRecord.count({ where: { orgId } }));
  c("eventRegistrations", await db.eventRegistration.count({ where: { orgId } }));
  c("careCases", await db.careCase.count({ where: { orgId } }));
  c("careNotes", await db.careNote.count({ where: { careCase: { orgId } } }));
  c("prayerRequests", await db.prayerRequest.count({ where: { orgId } }));
  c("messages", await db.message.count({ where: { orgId } }));
  c("assets", await db.asset.count({ where: { orgId } }));
  c("sermons", await db.sermon.count({ where: { orgId } }));
  c("volunteerRoles", await db.volunteerRole.count({ where: { orgId } }));
  c("assignments", await db.assignment.count({ where: { orgId } }));
  c("whatsappContacts", await db.whatsAppContact.count({ where: { orgId } }));
  c("chatConversations", await db.chatConversation.count({ where: { orgId } }));
  c("documents", await db.document.count({ where: { orgId } }));
  c("accounting/journalEntries", await db.journalEntry.count({ where: { orgId } }));
  const people = await db.person.findMany({ where: { orgId, deletedAt: null }, select: { firstName: true, lastName: true } });
  console.log("remaining people:", people.map((p) => `${p.firstName} ${p.lastName}`).join(", "));
  await db.$disconnect();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
