/* Grant the Meetings module level to the org's stored roles (a new module key
 * defaults to OFF for already-seeded roles). owner=4 (policies+audit),
 * leaders=3 (schedule), others=1 (join). Run once after adding the module. */
import { db } from "../src/server/db";

const LEVELS: Record<string, number> = {
  owner: 4,
  campus_admin: 3,
  pastor: 3,
  ministry_leader: 3,
  head_usher: 1,
  minister: 1,
  finance: 1,
  volunteer: 1,
  member: 1,
  worship_team: 1,
};

async function main() {
  const org = await db.organization.findFirst({ select: { id: true } });
  if (!org) throw new Error("No org");
  const roles = await db.role.findMany({ where: { orgId: org.id }, select: { id: true, key: true, name: true, accessMatrix: true } });
  for (const role of roles) {
    const level = LEVELS[role.key] ?? 1;
    let matrix: Record<string, number> = {};
    try {
      matrix = JSON.parse(role.accessMatrix ?? "{}") as Record<string, number>;
    } catch {
      /* keep empty */
    }
    if (matrix.meetings === level) continue;
    matrix.meetings = level;
    await db.role.update({ where: { id: role.id }, data: { accessMatrix: JSON.stringify(matrix) } });
    console.log(`${role.name}: meetings=${level}`);
  }
  await db.$disconnect();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
