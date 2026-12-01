/* One-off: patch the portal seeder with standalone top-up blocks. */
import fs from "fs";

let s = fs.readFileSync("scripts/seed-portal-module-data.ts", "utf8");
const insert = `  // ── standalone top-ups (run regardless of the guarded blocks above) ──────────
  if ((await db.prayerRequest.count({ where: { orgId } })) === 0) {
    await db.prayerRequest.create({ data: { orgId, personId: david.personId, body: "Wisdom for the new building project decisions.", audience: "staff", status: "shared" } });
    await db.prayerRequest.create({ data: { orgId, personId: tom.personId, body: "Thanksgiving for full recovery.", audience: "church", status: "shared" } });
    console.log("prayerRequests: 2");
  }
  if ((await db.assignment.count({ where: { orgId } })) === 0) {
    const mediaRole = await db.volunteerRole.findFirst({ where: { orgId, name: "Media" }, select: { id: true } });
    const usherRole = await db.volunteerRole.findFirst({ where: { orgId, name: "Usher" }, select: { id: true } });
    const upcoming = await db.event.findFirst({ where: { orgId, status: "scheduled" }, select: { id: true } });
    if (mediaRole && upcoming) await db.assignment.create({ data: { orgId, personId: marcus.personId, volunteerRoleId: mediaRole.id, eventId: upcoming.id, startsAt: daysAhead(3), status: "confirmed" } });
    if (usherRole && upcoming) await db.assignment.create({ data: { orgId, personId: david.personId, volunteerRoleId: usherRole.id, eventId: upcoming.id, startsAt: daysAhead(3), status: "confirmed" } });
    console.log("assignments: 2");
  }
  if ((await db.journalEntry.count({ where: { orgId } })) === 0) {
    const bank = await db.account.findFirst({ where: { orgId, code: "1010" }, select: { id: true } });
    const income = await db.account.findFirst({ where: { orgId, code: "4010" }, select: { id: true } });
    const expense = await db.account.findFirst({ where: { orgId, code: "5010" }, select: { id: true } });
    if (bank && income && expense) {
      const entry = await db.journalEntry.create({ data: { orgId, reference: "JE-0001", date: daysAgo(5), description: "Offering deposited", status: "posted", createdByName: "Tom Balogun" } });
      await db.journalLine.create({ data: { orgId, entryId: entry.id, accountId: bank.id, debitCents: 150000, creditCents: 0, description: "Deposit - Sunday offering" } });
      await db.journalLine.create({ data: { orgId, entryId: entry.id, accountId: income.id, debitCents: 0, creditCents: 150000, description: "Offering income" } });
      await db.journalLine.create({ data: { orgId, entryId: entry.id, accountId: expense.id, debitCents: 50000, creditCents: 0, description: "Ministry supplies" } });
      await db.journalLine.create({ data: { orgId, entryId: entry.id, accountId: bank.id, debitCents: 0, creditCents: 50000, description: "Cash payment" } });
      console.log("journalEntries: 1");
    }
  }
  if ((await db.messageRecipient.count({ where: { orgId } })) === 0) {
    const msg = await db.message.findFirst({ where: { orgId }, select: { id: true } });
    if (msg) {
      for (const p of people) {
        await db.messageRecipient.create({ data: { orgId, messageId: msg.id, personId: p.personId, channel: "sms", address: p.email, status: "delivered" } });
      }
      console.log("messageRecipients: 4");
    }
  }
  await db.$disconnect();`;

s = s.replace(/  await db\.\$disconnect\(\);\r?\n\}/, insert + "\n}");
// assignments need a responseToken (unique per assignment)
s = s.replaceAll(
  'eventId: upcoming.id, startsAt: daysAhead(3), status: "confirmed" } });',
  'eventId: upcoming.id, startsAt: daysAhead(3), responseToken: Math.random().toString(36).slice(2, 12).toUpperCase(), status: "confirmed" } });',
);
s = s.replaceAll(
  'eventId: upcoming?.id, status: "confirmed" } });',
  'eventId: upcoming?.id, startsAt: daysAhead(3), responseToken: Math.random().toString(36).slice(2, 12).toUpperCase(), status: "confirmed" } });',
);
fs.writeFileSync("scripts/seed-portal-module-data.ts", s, "utf8");
console.log("patched:", s.includes("standalone top-ups") ? "ok" : "FAILED", "| tokens:", (s.match(/responseToken/g) ?? []).length);
