/* Seeds module data for the four portal users (post-reduction): giving,
 * events + attendance, care, prayer, assets, sermons, comms, serving.
 * Idempotent-ish: skips tables that already hold rows. */
import { db } from "../src/server/db";

const ORG_EMAILS = [
  "david@gracechapel.demo",
  "tom@gracechapel.demo",
  "grace@gracechapel.demo",
  "marcus@gracechapel.demo",
];

function daysAgo(n: number): Date {
  const d = new Date();
  d.setDate(d.getDate() - n);
  d.setHours(10, 0, 0, 0);
  return d;
}
function daysAhead(n: number): Date {
  const d = new Date();
  d.setDate(d.getDate() + n);
  d.setHours(17, 0, 0, 0);
  return d;
}

async function main() {
  const org = await db.organization.findFirst({ select: { id: true, name: true } });
  if (!org) throw new Error("No organization found.");
  const orgId = org.id;

  const users = await db.user.findMany({
    where: { email: { in: ORG_EMAILS } },
    select: { id: true, email: true, name: true, memberships: { select: { id: true, personId: true } } },
  });
  const people = users
    .map((u) => ({ email: u.email, membershipId: u.memberships[0]?.id ?? null, personId: u.memberships[0]?.personId ?? null, name: u.name }))
    .filter((p): p is { email: string; membershipId: string; personId: string; name: string } => !!p.personId);
  if (people.length !== 4) throw new Error(`Expected 4 portal persons, found ${people.length}`);
  const byEmail = (email: string) => people.find((p) => p.email.startsWith(email))!;
  const david = byEmail("david@");
  const tom = byEmail("tom@");
  const grace = byEmail("grace@");
  const marcus = byEmail("marcus@");
  const persons = people.map((p) => p.personId);
  const campus = await db.campus.findFirst({ where: { orgId }, select: { id: true } });

  // â”€â”€ birthdays + wedding anniversaries for the celebration module â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  const today = new Date();
  const spread = (offsetDays: number, year: number): Date => {
    const d = new Date(today);
    d.setDate(d.getDate() + offsetDays);
    d.setFullYear(year);
    d.setHours(12, 0, 0, 0);
    return d;
  };
  const birthData: Array<[string, Date]> = [
    ["david@", spread(3, 1982)],
    ["tom@", spread(9, 1979)],
    ["grace@", spread(-2, 1986)],
    ["marcus@", spread(16, 1991)],
  ];
  const annivData: Array<[string, Date]> = [
    ["david@", spread(1, 2013)],
    ["tom@", spread(12, 2011)],
    ["grace@", spread(25, 2015)],
    ["marcus@", spread(40, 2018)],
  ];
  for (const [email, bd] of birthData) await db.person.update({ where: { id: byEmail(email).personId }, data: { birthdate: bd, directoryPrivacy: JSON.stringify({ birthday: true, anniversary: true, phone: true, email: true }) } });
  for (const [email, anniv] of annivData) await db.person.update({ where: { id: byEmail(email).personId }, data: { weddingAnniversary: anniv } });
  console.log("birthdays + anniversaries set for the 4 portal users (this week + upcoming)");

  // â”€â”€ funds â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  let funds = await db.fund.findMany({ where: { orgId } });
  if (funds.length < 3) {
    const needed = [
      { name: "Tithes", code: "TITHE", type: "tithe" },
      { name: "Offering", code: "OFFER", type: "general" },
      { name: "Building Project", code: "BUILD", type: "building" },
    ];
    for (const f of needed) {
      if (!funds.some((x) => x.name === f.name)) await db.fund.create({ data: { orgId, name: f.name, code: f.code, type: f.type, isSystemFund: f.name === "Tithes" } });
    }
    funds = await db.fund.findMany({ where: { orgId } });
  }
  const tithe = funds.find((f) => f.type === "tithe") ?? funds[0];
  const building = funds.find((f) => f.type === "building") ?? funds[funds.length - 1];
  console.log("funds:", funds.length);

  // â”€â”€ giving â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  if ((await db.donation.count({ where: { orgId } })) === 0) {
    const methods = ["cash", "card", "transfer", "check"];
    let i = 0;
    for (const p of people) {
      for (const weeksAgo of [3, 7, 14, 21, 35, 49]) {
        const amount = 20000 + ((i * 37) % 15) * 5000; // â‚¦20kâ€“â‚¦90k in kobo terms handled by caller
        const donation = await db.donation.create({
          data: {
            orgId,
            personId: p.personId,
            amountCents: (amount / 100) * 100,
            method: methods[i % methods.length],
            status: "posted",
            receivedOn: daysAgo(weeksAgo),
            memo: "Demo gift",
            createdByName: p.name,
          },
        });
        await db.donationSplit.create({
          data: { orgId, donationId: donation.id, fundId: i % 3 === 0 ? building.id : tithe.id, amountCents: donation.amountCents },
        });
        i++;
      }
    }
    await db.pledge.create({
      data: {
        orgId,
        personId: david.personId,
        fundId: building.id,
        campaign: "Building Project 2026",
        amountCents: 5_000_000,
        frequency: "monthly",
        startsOn: new Date(),
        endsOn: daysAhead(120),
        status: "active",
        notes: "Founding building pledge",
      },
    });
  }
  console.log("donations:", await db.donation.count({ where: { orgId } }), "pledges:", await db.pledge.count({ where: { orgId } }));

  // â”€â”€ events + attendance â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  if ((await db.event.count({ where: { orgId } })) === 0 && campus) {
    const pastService = await db.event.create({
      data: { orgId, campusId: campus.id, name: "Sunday Celebration Service", kind: "service", startsAt: daysAgo(7), endsAt: new Date(daysAgo(7).getTime() + 2 * 3600_000), status: "completed", checkinEnabled: true, createdByName: "David Okonkwo" },
    });
    await db.event.create({ data: { orgId, campusId: campus.id, name: "Midweek Bible Study", kind: "group_meeting", startsAt: daysAgo(3), endsAt: new Date(daysAgo(3).getTime() + 90 * 60_000), status: "completed", createdByName: "Grace Eze" } });
    await db.event.create({ data: { orgId, campusId: campus.id, name: "Youth Convention", kind: "convention", startsAt: daysAhead(14), endsAt: daysAhead(16), status: "scheduled", registrationEnabled: true, capacity: 120, createdByName: "Marcus Nwosu" } });
    await db.event.create({ data: { orgId, campusId: campus.id, name: "Sunday Celebration Service", kind: "service", startsAt: daysAhead(3), endsAt: new Date(daysAhead(3).getTime() + 2 * 3600_000), status: "scheduled", checkinEnabled: true, createdByName: "David Okonkwo" } });
    for (const p of people) {
      await db.attendanceRecord.create({
        data: { orgId, personId: p.personId, eventId: pastService.id, status: "present", method: "roster", checkedInAt: daysAgo(7) },
      });
    }
    for (const p of people.slice(0, 2)) {
      await db.eventRegistration.create({
        data: { orgId, eventId: pastService.id, personId: p.personId, status: "confirmed", registeredByName: p.name },
      });
    }
  }
  console.log("events:", await db.event.count({ where: { orgId } }), "attendance:", await db.attendanceRecord.count({ where: { orgId } }), "registrations:", await db.eventRegistration.count({ where: { orgId } }));

  // â”€â”€ care â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  if ((await db.careCase.count({ where: { orgId } })) === 0) {
    const c1 = await db.careCase.create({
      data: { orgId, personId: marcus.personId, type: "hospital", stage: "in_progress", ownerMembershipId: grace.membershipId, ownerName: grace.name, urgency: "high", summary: "Recovering from surgery â€” needs visitation and meals this week.", openedAt: daysAgo(4) },
    });
    await db.careNote.create({ data: { orgId, careCaseId: c1.id, authorName: "Grace Eze", kind: "visit", body: "First hospital visit done. Family is encouraged.", visibility: "staff", occurredAt: daysAgo(3) } });
    const c2 = await db.careCase.create({
      data: { orgId, personId: grace.personId, type: "counseling", stage: "new", ownerMembershipId: grace.membershipId, ownerName: grace.name, urgency: "normal", summary: "Requested pre-marital counseling sessions.", openedAt: daysAgo(2) },
    });
    await db.careNote.create({ data: { orgId, careCaseId: c2.id, authorName: "Grace Eze", kind: "call", body: "Introductory call completed; scheduling first session.", visibility: "staff", occurredAt: daysAgo(1) } });
    await db.prayerRequest.create({ data: { orgId, personId: david.personId, body: "Wisdom for the new building project decisions.", audience: "staff", status: "shared" } });
    await db.prayerRequest.create({ data: { orgId, personId: tom.personId, body: "Thanksgiving for full recovery.", audience: "church", status: "shared" } });
  }
  console.log("careCases:", await db.careCase.count({ where: { orgId } }), "prayerRequests:", await db.prayerRequest.count({ where: { orgId } }));

  // â”€â”€ assets â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  if ((await db.asset.count({ where: { orgId } })) === 0) {
    await db.asset.create({ data: { orgId, tag: "GCI-AST-0001", name: "Yamaha PSR-S975 Keyboard", category: "instrument", location: "Main Sanctuary", custodianName: "Media Department", condition: "good", serialNumber: "YMH-975-0012" } });
    await db.asset.create({ data: { orgId, tag: "GCI-AST-0002", name: "Sound Mixer â€” Behringer X32", category: "equipment", location: "Media Suite", custodianName: "Media Department", condition: "good", serialNumber: "BER-X32-7741" } });
    await db.asset.create({ data: { orgId, tag: "GCI-AST-0003", name: "Church Bus (18-seater)", category: "vehicle", location: "Parking Lot", custodianName: "Protocol Team", condition: "fair", serialNumber: "BUS-2019-445" } });
    await db.asset.create({ data: { orgId, tag: "GCI-AST-0004", name: "Projector â€” Epson EB-X51", category: "it", location: "Main Sanctuary", custodianName: "Media Department", condition: "good", serialNumber: "EPS-X51-093" } });
  }
  console.log("assets:", await db.asset.count({ where: { orgId } }));

  // â”€â”€ sermons â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  if ((await db.sermon.count({ where: { orgId } })) === 0) {
    const series = await db.sermonSeries.create({
      data: { orgId, title: "Anchored â€” Faith in the Storms", themeTags: JSON.stringify(["faith", "trust", "peace"]), startDate: daysAgo(28), createdByMembershipId: david.membershipId },
    });
    await db.sermon.create({ data: { orgId, seriesId: series.id, title: "Peace in the Middle", primaryScriptureRef: "Mark 4:35-41", theme: "Trust", targetDate: daysAgo(21), status: "preached", createdByMembershipId: david.membershipId } });
    await db.sermon.create({ data: { orgId, seriesId: series.id, title: "When God Is Silent", primaryScriptureRef: "Psalm 13", theme: "Waiting", targetDate: daysAgo(7), status: "preached", createdByMembershipId: david.membershipId } });
    await db.sermon.create({ data: { orgId, seriesId: series.id, title: "Anchored Souls", primaryScriptureRef: "Hebrews 6:19", theme: "Hope", targetDate: daysAhead(4), status: "draft", createdByMembershipId: david.membershipId } });
  }
  console.log("sermons:", await db.sermon.count({ where: { orgId } }));

  // â”€â”€ serving â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  if ((await db.volunteerRole.count({ where: { orgId } })) === 0) {
    const usherRole = await db.volunteerRole.create({ data: { orgId, campusId: (await db.campus.findFirst({ where: { orgId }, select: { id: true } }))!.id, name: "Usher", description: "Welcome and seating" } });
    const mediaRole = await db.volunteerRole.create({ data: { orgId, campusId: (await db.campus.findFirst({ where: { orgId }, select: { id: true } }))!.id, name: "Media", description: "Sound, projection and livestream" } });
    const upcoming = await db.event.findFirst({ where: { orgId, status: "scheduled" }, select: { id: true } });
    await db.assignment.create({ data: { orgId, personId: marcus.personId, volunteerRoleId: mediaRole.id, eventId: upcoming?.id, startsAt: daysAhead(3), status: "confirmed" } });
    await db.assignment.create({ data: { orgId, personId: david.personId, volunteerRoleId: usherRole.id, eventId: upcoming?.id, startsAt: daysAhead(3), status: "confirmed" } });
  }
  console.log("volunteerRoles:", await db.volunteerRole.count({ where: { orgId } }), "assignments:", await db.assignment.count({ where: { orgId } }));

  // â”€â”€ communications â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  if ((await db.message.count({ where: { orgId } })) === 0) {
    const msg = await db.message.create({
      data: { orgId, channel: "sms", subject: "Sunday reminder", bodyText: "Don't forget our Sunday service at 8:00 AM. Bring a friend!", fromName: "Grace Chapel", status: "sent", sentAt: daysAgo(2), createdByName: "David Okonkwo" },
    });
    for (const p of people) {
      await db.messageRecipient.create({ data: { orgId, messageId: msg.id, personId: p.personId, channel: "sms", address: p.email, status: "delivered" } });
    }
  }
  console.log("messages:", await db.message.count({ where: { orgId } }), "recipients:", await db.messageRecipient.count({ where: { orgId } }));

  // â”€â”€ accounting seed (minimal GL) â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  if ((await db.account.count({ where: { orgId } })) === 0) {
    const bank = await db.account.create({ data: { orgId, code: "1010", name: "Bank â€” GTBank", type: "asset" } });
    const income = await db.account.create({ data: { orgId, code: "4010", name: "Tithes & Offerings", type: "income" } });
    const expense = await db.account.create({ data: { orgId, code: "5010", name: "Ministry Expenses", type: "expense" } });
    const entry = await db.journalEntry.create({
      data: { orgId, reference: "JE-0001", date: daysAgo(5), description: "Offering deposited", status: "posted", createdByName: "Tom Balogun" },
    });
    await db.journalLine.create({ data: { orgId, entryId: entry.id, accountId: bank.id, debitCents: 150000, creditCents: 0, description: "Deposit â€” Sunday offering" } });
    await db.journalLine.create({ data: { orgId, entryId: entry.id, accountId: income.id, debitCents: 0, creditCents: 150000, description: "Offering income" } });
    await db.journalLine.create({ data: { orgId, entryId: entry.id, accountId: expense.id, debitCents: 50000, creditCents: 0, description: "Ministry supplies" } });
    await db.journalLine.create({ data: { orgId, entryId: entry.id, accountId: bank.id, debitCents: 0, creditCents: 50000, description: "Cash payment" } });
  }
  console.log("accounts:", await db.account.count({ where: { orgId } }), "journalEntries:", await db.journalEntry.count({ where: { orgId } }));

  console.log("\nâœ… Module data seeded for the 4 portal users.");
  // ── standalone top-ups (run regardless of the guarded blocks above) ──────────
  if ((await db.prayerRequest.count({ where: { orgId } })) === 0) {
    await db.prayerRequest.create({ data: { orgId, personId: david.personId, body: "Wisdom for the new building project decisions.", audience: "staff", status: "shared" } });
    await db.prayerRequest.create({ data: { orgId, personId: tom.personId, body: "Thanksgiving for full recovery.", audience: "church", status: "shared" } });
    console.log("prayerRequests: 2");
  }
  if ((await db.assignment.count({ where: { orgId } })) === 0) {
    const mediaRole = await db.volunteerRole.findFirst({ where: { orgId, name: "Media" }, select: { id: true } });
    const usherRole = await db.volunteerRole.findFirst({ where: { orgId, name: "Usher" }, select: { id: true } });
    const upcoming = await db.event.findFirst({ where: { orgId, status: "scheduled" }, select: { id: true } });
    if (mediaRole && upcoming) await db.assignment.create({ data: { orgId, personId: marcus.personId, volunteerRoleId: mediaRole.id, eventId: upcoming.id, startsAt: daysAhead(3), responseToken: Math.random().toString(36).slice(2, 12).toUpperCase(), status: "confirmed" } });
    if (usherRole && upcoming) await db.assignment.create({ data: { orgId, personId: david.personId, volunteerRoleId: usherRole.id, eventId: upcoming.id, startsAt: daysAhead(3), responseToken: Math.random().toString(36).slice(2, 12).toUpperCase(), status: "confirmed" } });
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
  // ── standalone top-ups (run regardless of the guarded blocks above) ──────────
  if ((await db.prayerRequest.count({ where: { orgId } })) === 0) {
    await db.prayerRequest.create({ data: { orgId, personId: david.personId, body: "Wisdom for the new building project decisions.", audience: "staff", status: "shared" } });
    await db.prayerRequest.create({ data: { orgId, personId: tom.personId, body: "Thanksgiving for full recovery.", audience: "church", status: "shared" } });
    console.log("prayerRequests: 2");
  }
  if ((await db.assignment.count({ where: { orgId } })) === 0) {
    const mediaRole = await db.volunteerRole.findFirst({ where: { orgId, name: "Media" }, select: { id: true } });
    const usherRole = await db.volunteerRole.findFirst({ where: { orgId, name: "Usher" }, select: { id: true } });
    const upcoming = await db.event.findFirst({ where: { orgId, status: "scheduled" }, select: { id: true } });
    if (mediaRole && upcoming) await db.assignment.create({ data: { orgId, personId: marcus.personId, volunteerRoleId: mediaRole.id, eventId: upcoming.id, startsAt: daysAhead(3), responseToken: Math.random().toString(36).slice(2, 12).toUpperCase(), status: "confirmed" } });
    if (usherRole && upcoming) await db.assignment.create({ data: { orgId, personId: david.personId, volunteerRoleId: usherRole.id, eventId: upcoming.id, startsAt: daysAhead(3), responseToken: Math.random().toString(36).slice(2, 12).toUpperCase(), status: "confirmed" } });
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
  await db.$disconnect();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
