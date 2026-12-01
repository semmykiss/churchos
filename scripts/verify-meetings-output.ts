/* Verify the meetings list/detail a portal host actually sees. */
import { db } from "../src/server/db";
import { listMeetings, getMeetingDetail } from "../src/server/services/meetings";
import type { SessionUser } from "@/server/permissions";

async function main() {
  const u = await db.user.findFirst({
    where: { email: "david@gracechapel.demo" },
    select: { id: true, email: true, name: true, memberships: { select: { id: true, personId: true, orgId: true } } },
  });
  const m = u?.memberships[0];
  if (!u || !m) throw new Error("portal user missing");
  const user: SessionUser = {
    sessionId: "verify",
    userId: u.id,
    membershipId: m.id,
    orgId: m.orgId,
    orgName: "Grace Chapel",
    campusId: null,
    campusName: null,
    email: u.email,
    name: u.name ?? "David",
    personId: m.personId,
    roleKeys: [],
    roleNames: [],
    permissions: ["meetings.view", "meetings.create", "meetings.admin"],
    moduleAccess: {},
    amr: "pwd",
  };
  const d = await listMeetings(user);
  console.log("live:", d.live.map((x) => `${x.title} (${x.status}, ${x.participantCount} in call)`));
  console.log("upcoming:", d.upcoming.map((x) => `${x.title} @ ${x.scheduledAt} host=${x.hostName} isHost=${x.isHost}`));
  console.log("past:", d.past.map((x) => `${x.title} [${x.status}] ${x.scheduledAt}`));
  console.log("provider:", d.provider);
  const up = d.upcoming[0] ?? d.past[0];
  if (up) {
    const detail = await getMeetingDetail(user, up.id);
    console.log("detail participants:", detail.participants.map((p) => `${p.name} (${p.role}/${p.status})`));
    console.log("detail messages:", detail.messages.length, "recordings:", detail.recordings.length);
  }
  await db.$disconnect();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
