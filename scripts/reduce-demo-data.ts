/* One-off demo-data reduction: keep ONLY the four portal-user people
 * (david/tom/grace/marcus @gracechapel.demo), reassign the module data that
 * gives each of them meaningful records (giving, attendance, events, care,
 * serving), and hard-delete every other person + their dependent rows.
 * Usage: bunx tsx scripts/reduce-demo-data.ts
 */
import { db } from "../src/server/db";

const PORTAL_EMAILS = [
  "david@gracechapel.demo",
  "tom@gracechapel.demo",
  "grace@gracechapel.demo",
  "marcus@gracechapel.demo",
];

async function main() {
  const users = await db.user.findMany({
    where: { email: { in: PORTAL_EMAILS } },
    select: { id: true, email: true, name: true, memberships: { select: { id: true, personId: true } } },
  });
  const memberships = users.flatMap((u) => u.memberships);
  const keptIds = memberships.map((m) => m.personId).filter((v): v is string => !!v);
  const keptSet = new Set(keptIds);
  const graceMembership = memberships.find((m) => users.find((u) => u.email === "grace@gracechapel.demo")?.memberships.some((x) => x.id === m.id));
  const davidPerson = keptIds[0];
  const marcusPerson = keptIds[keptIds.length - 1];
  console.log("kept persons:", keptIds.length);

  if (!davidPerson || !graceMembership) {
    console.error("Portal users not found — aborting (nothing changed).");
    process.exit(1);
  }

  // ── 1) reassign the data that should survive ───────────────────────────────
  // Giving: everything belongs to David (owner) — pledges too.
  const donRes = await db.donation.updateMany({ where: { personId: { notIn: keptIds } }, data: { personId: davidPerson } });
  const pledRes = await db.pledge.updateMany({ where: { personId: { notIn: keptIds } }, data: { personId: davidPerson } });
  const onlRes = await db.onlinePayment.updateMany({ where: { personId: { notIn: keptIds } }, data: { personId: davidPerson } });
  const recRes = await db.recurringGift.updateMany({ where: { personId: { notIn: keptIds } }, data: { personId: davidPerson } });
  const payRes = await db.paymentMethod.deleteMany({ where: { personId: { notIn: keptIds } } });
  console.log(`donations reassigned=${donRes.count} pledges=${pledRes.count} online=${onlRes.count} recurring=${recRes.count} paymentMethods deleted=${payRes.count}`);

  // Attendance: round-robin across the four.
  const staleAttendance = await db.attendanceRecord.findMany({ where: { personId: { notIn: keptIds } }, select: { id: true } });
  for (let i = 0; i < staleAttendance.length; i++) {
    await db.attendanceRecord.update({ where: { id: staleAttendance[i].id }, data: { personId: keptIds[i % keptIds.length] } });
  }
  console.log(`attendance reassigned=${staleAttendance.length}`);

  // Event registrations: round-robin.
  const staleRegs = await db.eventRegistration.findMany({ where: { personId: { notIn: keptIds } }, select: { id: true } });
  for (let i = 0; i < staleRegs.length; i++) {
    await db.eventRegistration.update({ where: { id: staleRegs[i].id }, data: { personId: keptIds[i % keptIds.length] } });
  }
  console.log(`eventRegistrations reassigned=${staleRegs.length}`);

  // Message recipients: round-robin.
  const staleRecips = await db.messageRecipient.findMany({ where: { personId: { notIn: keptIds } }, select: { id: true } });
  for (let i = 0; i < staleRecips.length; i++) {
    await db.messageRecipient.update({ where: { id: staleRecips[i].id }, data: { personId: keptIds[i % keptIds.length] } });
  }
  console.log(`messageRecipients reassigned=${staleRecips.length}`);

  // Care cases: subject round-robin, ownership → Grace Eze (care lead).
  const staleCases = await db.careCase.findMany({ where: { personId: { notIn: keptIds } }, select: { id: true } });
  for (let i = 0; i < staleCases.length; i++) {
    await db.careCase.update({ where: { id: staleCases[i].id }, data: { personId: keptIds[i % keptIds.length], ownerMembershipId: graceMembership.id } });
  }
  const caseOwner = await db.careCase.updateMany({ where: { ownerMembershipId: { notIn: memberships.map((m) => m.id) } }, data: { ownerMembershipId: graceMembership.id } });
  console.log(`careCases reassigned=${staleCases.length} owners fixed=${caseOwner.count}`);

  // Serving: assignments belong to Marcus.
  const asnRes = await db.assignment.updateMany({ where: { personId: { notIn: keptIds } }, data: { personId: marcusPerson, swapRequestedWithPersonId: null } });
  console.log(`assignments reassigned=${asnRes.count}`);

  // ── 2) null out loose person references ────────────────────────────────────
  const n1 = await db.aiCrisisFlag.updateMany({ where: { flaggedPersonId: { notIn: keptIds } }, data: { flaggedPersonId: null } });
  const n3 = await db.publicFormSubmission.updateMany({ where: { OR: [{ duplicateOfPersonId: { notIn: keptIds } }, { convertedPersonId: { notIn: keptIds } }] }, data: { duplicateOfPersonId: null, convertedPersonId: null } });
  const n4 = await db.whatsAppContact.updateMany({ where: { personId: { notIn: keptIds } }, data: { personId: null } });
  const n6 = await db.group.updateMany({ where: { leaderPersonId: { notIn: keptIds } }, data: { leaderPersonId: davidPerson } });
  console.log(`loose refs nulled: crisis=${n1.count} forms=${n3.count} whatsapp=${n4.count} groupLeaders=${n6.count}`);

  // ── 3) delete per-person dependent rows for removed people ─────────────────
  const notIn = { notIn: keptIds };
  const del: Array<[string, number]> = [];
  del.push(["stageHistory", (await db.stageHistory.deleteMany({ where: { personId: notIn } })).count]);
  del.push(["personMilestones", (await db.personMilestone.deleteMany({ where: { personId: notIn } })).count]);
  del.push(["personNotes", (await db.personNote.deleteMany({ where: { personId: notIn } })).count]);
  del.push(["personConsents", (await db.personConsent.deleteMany({ where: { personId: notIn } })).count]);
  del.push(["personTags", (await db.personTag.deleteMany({ where: { personId: notIn } })).count]);
  del.push(["personRelationships", (await db.personRelationship.deleteMany({ where: { OR: [{ fromPersonId: notIn }, { toPersonId: notIn }] } })).count]);
  del.push(["joinRequests", (await db.joinRequest.deleteMany({ where: { personId: notIn } })).count]);
  del.push(["blockoutDates", (await db.blockoutDate.deleteMany({ where: { personId: notIn } })).count]);
  // pipeline positions + their executions (executions link via positionId)
  const removedPositions = await db.personPipelinePosition.findMany({ where: { personId: notIn }, select: { id: true } });
  if (removedPositions.length) {
    del.push(["followUpExecutions", (await db.followUpExecution.deleteMany({ where: { positionId: { in: removedPositions.map((p) => p.id) } } })).count]);
  }
  del.push(["pipelinePositions", (await db.personPipelinePosition.deleteMany({ where: { personId: notIn } })).count]);
  del.push(["followUpTasks", (await db.followUpTask.deleteMany({ where: { personId: notIn } })).count]);
  del.push(["connectionNotes", (await db.connectionNote.deleteMany({ where: { personId: notIn } })).count]);
  del.push(["memberRiskFlags", (await db.memberRiskFlag.deleteMany({ where: { personId: notIn } })).count]);
  del.push(["riskFlagHistory", (await db.riskFlagHistory.deleteMany({ where: { personId: notIn } })).count]);
  del.push(["servingConfigs", (await db.servingConfig.deleteMany({ where: { personId: notIn } })).count]);
  del.push(["staffPayProfiles", (await db.staffPayProfile.deleteMany({ where: { personId: notIn } })).count]);
  del.push(["communicationPrefs", (await db.communicationPreference.deleteMany({ where: { personId: notIn } })).count]);
  del.push(["givingStatements", (await db.givingStatement.deleteMany({ where: { personId: notIn } })).count]);
  console.log("dependent rows deleted:", del.map(([t, n]) => `${t}=${n}`).join(", "));

  // Group members: remove the departed, keep portal users' memberships.
  const gmRes = await db.groupMember.deleteMany({ where: { personId: notIn } });
  console.log(`groupMembers deleted=${gmRes.count}`);

  // Direct (1:1) chats involving removed people — participants + messages.
  const directChats = await db.chatConversation.findMany({ where: { type: "direct", directKey: { not: null } }, select: { id: true, directKey: true } });
  let chatsDeleted = 0;
  for (const c of directChats) {
    const parts = (c.directKey ?? "").split(":");
    const a = parts[1] ?? "";
    const b = parts[2] ?? "";
    if (parts.length === 3 && (!keptSet.has(a) || !keptSet.has(b))) {
      await db.chatMessage.deleteMany({ where: { conversationId: c.id } });
      await db.chatParticipant.deleteMany({ where: { conversationId: c.id } });
      await db.chatConversation.delete({ where: { id: c.id } });
      chatsDeleted++;
    }
  }
  const cpRes = await db.chatParticipant.deleteMany({ where: { personId: notIn } });
  console.log(`directChats deleted=${chatsDeleted} chatParticipants deleted=${cpRes.count}`);

  // Households: remove departed members, fix heads, drop empty households.
  const hmRes = await db.householdMember.deleteMany({ where: { personId: notIn } });
  const emptied = await db.household.findMany({
    where: { members: { none: {} } },
    select: { id: true },
  });
  await db.household.updateMany({ where: { id: { in: emptied.map((h) => h.id) } }, data: { headPersonId: null } });
  const hhRes = await db.household.deleteMany({ where: { id: { in: emptied.map((h) => h.id) } } });
  // re-point heads to kept members when the head was removed
  const households = await db.household.findMany({ where: { headPersonId: { notIn: keptIds } }, select: { id: true, members: { select: { personId: true, role: true } } } });
  for (const h of households) {
    const nextHead = h.members.find((m) => m.role === "head") ?? h.members[0];
    if (nextHead) await db.household.update({ where: { id: h.id }, data: { headPersonId: nextHead.personId } });
  }
  console.log(`householdMembers deleted=${hmRes.count} emptyHouseholds deleted=${hhRes.count}`);

  // ── 4) delete the departed people ──────────────────────────────────────────
  const gone = await db.person.deleteMany({ where: { id: notIn } });
  console.log(`PEOPLE deleted=${gone.count} — remaining=${await db.person.count()}`);

  await db.$disconnect();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
