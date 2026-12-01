/* Portal-user module coverage — idempotent top-up.
 *
 * Demo DB keeps ONLY the four portal users (david/tom/grace/marcus). This makes
 * sure every module has meaningful rows owned by / linked to THEM, without
 * duplicating what already exists:
 *   households, pledges, batches, event registrations, attendance, WhatsApp
 *   contacts, pipeline (stages + positions + follow-up tasks), meetings,
 *   workflows, notifications, documents, chat, accounting (via sibling script).
 *
 * Safe to re-run: every block guards on existence.
 * Usage: npx tsx scripts/seed-portal-coverage.ts
 */
import { randomBytes } from "node:crypto";
import { createHash } from "node:crypto";
import { db } from "../src/server/db";

const EMAILS = ["david@gracechapel.demo", "tom@gracechapel.demo", "grace@gracechapel.demo", "marcus@gracechapel.demo"];

function daysAgo(n: number, hour = 10): Date {
  const d = new Date();
  d.setDate(d.getDate() - n);
  d.setHours(hour, 0, 0, 0);
  return d;
}
function daysAhead(n: number, hour = 17): Date {
  const d = new Date();
  d.setDate(d.getDate() + n);
  d.setHours(hour, 0, 0, 0);
  return d;
}
const tok = () => randomBytes(8).toString("hex").toUpperCase();

async function main() {
  const org = await db.organization.findFirst({ select: { id: true, name: true } });
  if (!org) throw new Error("No organization found.");
  const orgId = org.id;

  const users = await db.user.findMany({
    where: { email: { in: EMAILS } },
    select: { id: true, email: true, name: true, memberships: { select: { id: true, personId: true } } },
  });
  const people = users
    .map((u) => ({
      userId: u.id,
      email: u.email,
      membershipId: u.memberships[0]?.id ?? null,
      personId: u.memberships[0]?.personId ?? null,
      name: u.name ?? u.email,
    }))
    .filter((p): p is { userId: string; email: string; membershipId: string; personId: string; name: string } => !!p.personId && !!p.membershipId);
  if (people.length !== 4) throw new Error(`Expected 4 portal persons, found ${people.length}`);
  const campus = await db.campus.findFirst({ where: { orgId }, select: { id: true } });
  const campusId = campus?.id;

  // ── households (one per person, each as head) ──────────────────────────────
  for (const p of people) {
    const existing = await db.householdMember.findFirst({ where: { personId: p.personId, endedAt: null }, select: { id: true } });
    if (existing) continue;
    const household = await db.household.create({
      data: {
        orgId,
        name: `${p.name.split(" ").slice(-1)[0]} Family`,
        headPersonId: p.personId,
        campusId,
        city: "Lagos",
        region: "Lagos",
        country: "NG",
      },
    });
    await db.householdMember.create({
      data: { householdId: household.id, personId: p.personId, role: "head", isPrimaryContact: true },
    });
  }
  console.log("households:", await db.household.count({ where: { orgId } }));

  // ── pledges (one active per person) ────────────────────────────────────────
  let funds = await db.fund.findMany({ where: { orgId } });
  if (!funds.length) {
    await db.fund.create({ data: { orgId, name: "Tithes", code: "TITHE", type: "tithe", isSystemFund: true } });
    funds = await db.fund.findMany({ where: { orgId } });
  }
  const building = funds.find((f) => f.type === "building") ?? funds[0];
  const pledges = [
    { campaign: "Building Project 2026", amountCents: 5_000_000, frequency: "monthly" },
    { campaign: "Missions Fund", amountCents: 1_200_000, frequency: "monthly" },
    { campaign: "Youth Camp", amountCents: 300_000, frequency: "one_time" },
    { campaign: "Building Project 2026", amountCents: 2_000_000, frequency: "quarterly" },
  ];
  for (let i = 0; i < people.length; i++) {
    const p = people[i];
    const has = await db.pledge.count({ where: { orgId, personId: p.personId } });
    if (has) continue;
    await db.pledge.create({
      data: {
        orgId,
        personId: p.personId,
        fundId: building.id,
        campaign: pledges[i].campaign,
        amountCents: pledges[i].amountCents,
        frequency: pledges[i].frequency,
        startsOn: daysAgo(60),
        endsOn: daysAhead(180),
        status: "active",
        notes: "Demo pledge",
      },
    });
  }
  console.log("pledges:", await db.pledge.count({ where: { orgId } }));

  // ── offering batches (last two Sundays) + attach unbilled donations ────────
  if (campusId && (await db.batch.count({ where: { orgId } })) === 0) {
    const dates = [daysAgo(7), daysAgo(14)];
    for (const [i, d] of dates.entries()) {
      const batch = await db.batch.create({
        data: {
          orgId,
          campusId,
          name: i === 0 ? "Sunday Offering — Last Week" : "Sunday Offering — Two Weeks Ago",
          kind: "offering",
          serviceDate: d,
          status: "posted",
          totalCents: 0,
          countedByOne: people[1].name,
          countedByTwo: people[2].name,
          postedByName: people[0].name,
          postedAt: d,
          verificationStatus: "accountant_verified",
        },
      });
      // attach donations from the same week that have no batch yet
      const donations = await db.donation.findMany({
        where: { orgId, batchId: null, receivedOn: { gte: new Date(d.getTime() - 3 * 86400_000), lte: new Date(d.getTime() + 3 * 86400_000) } },
        select: { id: true, amountCents: true },
      });
      const total = donations.reduce((s, x) => s + x.amountCents, 0);
      if (donations.length) await db.donation.updateMany({ where: { id: { in: donations.map((x) => x.id) } }, data: { batchId: batch.id } });
      await db.batch.update({ where: { id: batch.id }, data: { totalCents: total } });
    }
  }
  console.log("batches:", await db.batch.count({ where: { orgId } }));

  // ── event registrations + extra attendance ─────────────────────────────────
  const upcoming = await db.event.findFirst({ where: { orgId, status: "scheduled" }, orderBy: { startsAt: "asc" }, select: { id: true } });
  if (upcoming) {
    for (const p of people) {
      const has = await db.eventRegistration.findFirst({ where: { orgId, eventId: upcoming.id, personId: p.personId }, select: { id: true } });
      if (has) continue;
      await db.eventRegistration.create({
        data: { orgId, eventId: upcoming.id, personId: p.personId, status: "confirmed", qrToken: `REG-${tok()}`, createdByName: p.name },
      });
    }
  }
  const pastEvents = await db.event.findMany({ where: { orgId, status: "completed" }, select: { id: true }, take: 3 });
  for (const ev of pastEvents) {
    for (const p of people) {
      const has = await db.attendanceRecord.findFirst({ where: { orgId, eventId: ev.id, personId: p.personId }, select: { id: true } });
      if (has) continue;
      await db.attendanceRecord.create({
        data: { orgId, eventId: ev.id, personId: p.personId, status: "present", method: "roster", checkedInAt: daysAgo(7) },
      });
    }
  }
  console.log("registrations:", await db.eventRegistration.count({ where: { orgId } }), "attendance:", await db.attendanceRecord.count({ where: { orgId } }));

  // ── WhatsApp contacts (opted in) ───────────────────────────────────────────
  const personRows = await db.person.findMany({ where: { id: { in: people.map((p) => p.personId) } }, select: { id: true, firstName: true, lastName: true, phoneE164: true, phone: true } });
  for (const p of personRows) {
    const phone = p.phoneE164 || p.phone;
    if (!phone) continue;
    await db.whatsAppContact.upsert({
      where: { orgId_phoneNumber: { orgId, phoneNumber: phone } },
      update: { personId: p.id, optedIn: true, optedInAt: daysAgo(20) },
      create: { orgId, personId: p.id, phoneNumber: phone, displayName: `${p.firstName} ${p.lastName}`, optedIn: true, optedInAt: daysAgo(20), lastInboundAt: daysAgo(1) },
    });
  }
  console.log("whatsappContacts:", await db.whatsAppContact.count({ where: { orgId } }));

  // ── pipeline: stages, positions, follow-up tasks ───────────────────────────
  if ((await db.pipelineStage.count({ where: { orgId } })) === 0) {
    const stages = [
      { name: "First Visit", mapsToLifecycleStage: "guest", color: "emerald" },
      { name: "Connected", mapsToLifecycleStage: "returning_guest", color: "amber" },
      { name: "Growing", mapsToLifecycleStage: "attender", color: "violet" },
      { name: "Serving", mapsToLifecycleStage: "leader", color: "teal" },
    ];
    for (const [i, s] of stages.entries()) {
      await db.pipelineStage.create({ data: { orgId, name: s.name, sortOrder: i, mapsToLifecycleStage: s.mapsToLifecycleStage, color: s.color } });
    }
  }
  const stages = await db.pipelineStage.findMany({ where: { orgId }, orderBy: { sortOrder: "asc" } });
  const stageFor = (lifecycle: string) => {
    const match = stages.find((s) => s.mapsToLifecycleStage === lifecycle);
    return match ?? stages[Math.min(stages.length - 1, 0)];
  };
  const lifecycle = await db.person.findMany({ where: { id: { in: people.map((p) => p.personId) } }, select: { id: true, lifecycleStage: true } });
  for (const l of lifecycle) {
    await db.personPipelinePosition.upsert({
      where: { personId: l.id },
      update: {},
      create: { orgId, personId: l.id, pipelineStageId: stageFor(l.lifecycleStage).id, enteredStageAt: daysAgo(30), enteredByName: "Demo seed" },
    });
  }
  const taskTitles = ["Welcome call", "Check in after service", "Pray together this week", "Confirm small-group placement"];
  for (let i = 0; i < people.length; i++) {
    const p = people[i];
    const open = await db.followUpTask.count({ where: { orgId, personId: p.personId, status: { in: ["pending", "overdue"] } } });
    if (open) continue;
    await db.followUpTask.create({
      data: { orgId, personId: p.personId, title: taskTitles[i], assignedToMembershipId: p.membershipId, assignedToName: p.name, dueDate: daysAhead(2), status: "pending" },
    });
  }
  console.log("pipelineStages:", stages.length, "positions:", await db.personPipelinePosition.count({ where: { orgId } }), "tasks:", await db.followUpTask.count({ where: { orgId } }));

  // ── meetings (one upcoming leadership meeting) ─────────────────────────────
  if ((await db.meeting.count({ where: { orgId, status: { in: ["scheduled", "ongoing"] } } })) === 0) {
    const meeting = await db.meeting.create({
      data: {
        orgId,
        createdByMembershipId: people[0].membershipId,
        title: "Leadership Huddle",
        description: "Weekly pastor + department leads sync.",
        agenda: "1. Sunday review\n2. Building project\n3. Care follow-ups",
        category: "leadership",
        accessType: "private",
        scheduledAt: daysAhead(2, 18),
        durationMins: 45,
        recurrence: "weekly",
        createdByName: people[0].name,
      },
    });
    for (let i = 0; i < people.length; i++) {
      await db.meetingParticipant.create({
        data: { orgId, meetingId: meeting.id, personId: people[i].personId, userId: people[i].userId, name: people[i].name, role: i === 0 ? "host" : "participant", status: "accepted" },
      });
    }
    await db.meetingChatMessage.create({
      data: { orgId, meetingId: meeting.id, senderUserId: people[0].userId, senderName: people[0].name, body: "Agenda is up — see you Thursday." },
    });
  }
  console.log("meetings:", await db.meeting.count({ where: { orgId } }));

  // ── workflows (2 active) + a couple of runs ────────────────────────────────
  const workflows = [
    { name: "New guest welcome", triggerType: "first_visit", steps: JSON.stringify([{ type: "task", title: "Call the guest" }, { type: "sms", body: "Thanks for visiting!" }]) },
    { name: "Three-week absence check-in", triggerType: "three_week_absence", steps: JSON.stringify([{ type: "task", title: "Pastoral check-in" }]) },
  ];
  for (const w of workflows) {
    const has = await db.workflow.findUnique({ where: { orgId_triggerType: { orgId, triggerType: w.triggerType } }, select: { id: true } });
    if (has) continue;
    const created = await db.workflow.create({
      data: { orgId, name: w.name, triggerType: w.triggerType, triggerConfig: JSON.stringify({ delayDays: 1 }), steps: w.steps, isActive: true, createdByName: people[0].name },
    });
    await db.workflowRun.create({
      data: { orgId, workflowId: created.id, subjectType: "person", subjectId: people[3].personId, subjectName: people[3].name, status: "completed", currentStep: 1, firedReason: "fired", detail: "Demo run", idempotencyKey: `demo-${w.triggerType}-${people[3].personId}` },
    });
  }
  console.log("workflows:", await db.workflow.count({ where: { orgId } }));

  // ── notifications (a few per user) ─────────────────────────────────────────
  for (const p of people) {
    const has = await db.notification.count({ where: { orgId, userId: p.userId } });
    if (has) continue;
    await db.notification.createMany({
      data: [
        { orgId, userId: p.userId, module: "care", type: "care.case.open", title: "Care case needs attention", body: "A high-urgency case is awaiting a visit.", linkModule: "care", createdAt: daysAgo(1) },
        { orgId, userId: p.userId, module: "events", type: "events.registration", title: "New event registration", body: "Someone registered for Youth Convention.", linkModule: "events", createdAt: daysAgo(2) },
        { orgId, userId: p.userId, module: "pipeline", type: "pipeline.task.assigned", title: "Follow-up due tomorrow", body: "You have a pending follow-up task.", linkModule: "pipeline", createdAt: daysAgo(3) },
      ],
    });
  }
  console.log("notifications:", await db.notification.count({ where: { orgId } }));

  // ── documents (2 published resources) ──────────────────────────────────────
  if ((await db.document.count({ where: { orgId } })) === 0) {
    const docs = [
      { title: "Child Protection Policy", category: "policy", accessLevel: "members", fileName: "child-protection-policy.pdf", mime: "application/pdf" },
      { title: "Sunday Service Run Sheet", category: "template", accessLevel: "leaders", fileName: "sunday-run-sheet.pdf", mime: "application/pdf" },
    ];
    for (const d of docs) {
      const bytes = Buffer.from(`Demo document: ${d.title}\nGrace Chapel`);
      const checksum = createHash("sha256").update(bytes).digest("hex");
      const storageKey = `demo/${checksum.slice(0, 24)}-${d.fileName}`;
      const doc = await db.document.create({
        data: {
          orgId,
          title: d.title,
          description: "Demo resource seeded for portal users.",
          category: d.category,
          accessLevel: d.accessLevel,
          status: "published",
          fileName: d.fileName,
          mimeType: d.mime,
          byteSize: bytes.length,
          checksum,
          storageKey,
          scanStatus: "clean",
          ownerId: people[0].membershipId,
          ownerName: people[0].name,
          approvedByName: people[0].name,
          approvedAt: daysAgo(10),
          createdAt: daysAgo(10),
        },
      });
      await db.documentVersion.create({
        data: { orgId, documentId: doc.id, version: 1, fileName: d.fileName, mimeType: d.mime, byteSize: bytes.length, checksum, storageKey, changelog: "Initial upload", scanStatus: "clean", uploadedById: people[0].membershipId, uploadedByName: people[0].name },
      });
    }
  }
  console.log("documents:", await db.document.count({ where: { orgId } }));

  // ── chat: church-wide conversation with every portal user ──────────────────
  let conv = await db.chatConversation.findFirst({ where: { orgId, type: "churchwide" }, select: { id: true } });
  if (!conv) {
    conv = await db.chatConversation.create({ data: { orgId, type: "churchwide", title: "Grace Chapel", createdById: people[0].membershipId } });
  }
  for (const p of people) {
    await db.chatParticipant.upsert({
      where: { conversationId_personId: { conversationId: conv.id, personId: p.personId } },
      update: {},
      create: { orgId, conversationId: conv.id, personId: p.personId, label: p.name },
    });
  }
  if ((await db.chatMessage.count({ where: { orgId, conversationId: conv.id } })) === 0) {
    await db.chatMessage.createMany({
      data: [
        { orgId, conversationId: conv.id, senderPersonId: people[0].personId, senderUserId: people[0].userId, senderName: people[0].name, body: "Welcome to the church-wide chat! 🙏", createdAt: daysAgo(2, 9) },
        { orgId, conversationId: conv.id, senderPersonId: people[2].personId, senderUserId: people[2].userId, senderName: people[2].name, body: "Thanks Pastor — blessed to be here.", createdAt: daysAgo(2, 10) },
        { orgId, conversationId: conv.id, senderPersonId: people[3].personId, senderUserId: people[3].userId, senderName: people[3].name, body: "Media team is set for Sunday.", createdAt: daysAgo(1, 16) },
      ],
    });
  }
  console.log("chatMessages:", await db.chatMessage.count({ where: { orgId } }));

  // ── accounting: balanced journal entries (cashbook has activity) ───────────
  if ((await db.journalEntry.count({ where: { orgId } })) === 0) {
    const accounts = await db.account.findMany({ where: { orgId }, select: { id: true, code: true } });
    const byCode = (code: string) => accounts.find((a) => a.code === code)?.id;
    const bank = byCode("1010");
    const tithe = byCode("4010") ?? byCode("4000");
    const expense = byCode("5100") ?? byCode("5000");
    if (bank && tithe && expense) {
      const entries: Array<{ memo: string; date: Date; debit: string; credit: string; amount: number }> = [
        { memo: "Sunday tithes & offerings", date: daysAgo(56), debit: bank, credit: tithe, amount: 185_000_00 },
        { memo: "Sunday tithes & offerings", date: daysAgo(42), debit: bank, credit: tithe, amount: 162_500_00 },
        { memo: "Sunday tithes & offerings", date: daysAgo(28), debit: bank, credit: tithe, amount: 210_000_00 },
        { memo: "Sunday tithes & offerings", date: daysAgo(14), debit: bank, credit: tithe, amount: 197_500_00 },
        { memo: "Sunday tithes & offerings", date: daysAgo(7), debit: bank, credit: tithe, amount: 224_000_00 },
        { memo: "Office supplies & utilities", date: daysAgo(21), debit: expense, credit: bank, amount: 48_000_00 },
        { memo: "Youth convention logistics", date: daysAgo(10), debit: expense, credit: bank, amount: 92_000_00 },
      ];
      for (const [i, e] of entries.entries()) {
        const je = await db.journalEntry.create({
          data: {
            orgId,
            entryDate: e.date,
            memo: e.memo,
            sourceType: "manual",
            sourceId: `demo-je-${i + 1}`,
            reference: `JE-2026-${String(i + 1).padStart(4, "0")}`,
            createdByName: people[0].name,
          },
        });
        await db.journalLine.createMany({
          data: [
            { orgId, journalEntryId: je.id, accountId: e.debit, debitCents: e.amount, creditCents: 0 },
            { orgId, journalEntryId: je.id, accountId: e.credit, debitCents: 0, creditCents: e.amount },
          ],
        });
      }
    }
  }
  console.log("journalEntries:", await db.journalEntry.count({ where: { orgId } }));

  console.log("\n✅ Portal-user coverage complete.");
  await db.$disconnect();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
