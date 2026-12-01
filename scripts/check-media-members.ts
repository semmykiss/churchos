/* Check who is in the Media group. */
import { PrismaClient } from "@prisma/client";
const db = new PrismaClient();

async function main() {
  const grp = await db.group.findFirst({ where: { name: "Media" }, select: { id: true, name: true } });
  if (!grp) {
    console.log("No Media group");
    return;
  }
  const members = await db.groupMember.findMany({
    where: { groupId: grp.id, status: "active" },
    include: { person: { select: { firstName: true, lastName: true } } },
  });
  console.log(
    "Media members: " + members.map((m) => `${m.person.firstName} ${m.person.lastName} (${m.role})`).join(", "),
  );
  const users = await db.user.findMany({
    where: { email: { in: ["david@gracechapel.demo", "tom@gracechapel.demo", "grace@gracechapel.demo", "marcus@gracechapel.demo"] } },
    select: { email: true, memberships: { select: { personId: true } } },
  });
  for (const u of users) {
    const pid = u.memberships[0]?.personId;
    const inMedia = pid
      ? await db.groupMember.findFirst({ where: { groupId: grp.id, personId: pid, status: "active" }, select: { id: true } })
      : null;
    console.log(`${u.email} → inMedia: ${!!inMedia}`);
  }
  await db.$disconnect();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
