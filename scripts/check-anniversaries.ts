/* Diagnostic: check wedding-anniversary data + privacy opt-ins. */
import { PrismaClient } from "@prisma/client";
const db = new PrismaClient();

async function main() {
  const org = await db.organization.findFirst({ select: { id: true, name: true, settings: true } });
  console.log("org:", org?.name, org?.id);
  console.log("org settings aiAssistantEnabled/raw:", (org?.settings ?? "").slice(0, 200));

  const withAnniv = await db.person.findMany({
    where: { deletedAt: null, weddingAnniversary: { not: null } },
    select: { firstName: true, lastName: true, weddingAnniversary: true, directoryPrivacy: true, status: true, email: true },
    take: 20,
  });
  console.log("persons WITH weddingAnniversary:", withAnniv.length);
  for (const p of withAnniv) {
    console.log(` - ${p.firstName} ${p.lastName} anniv=${new Date(p.weddingAnniversary!).toISOString().slice(0, 10)} status=${p.status} privacy=${p.directoryPrivacy}`);
  }

  const withBday = await db.person.count({ where: { deletedAt: null, birthdate: { not: null } } });
  console.log("persons WITH birthdate:", withBday);

  const opted = await db.person.count({
    where: { deletedAt: null, directoryPrivacy: { contains: "anniversary" } },
  });
  console.log("persons with anniversary opt-in in privacy JSON:", opted);

  await db.$disconnect();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
