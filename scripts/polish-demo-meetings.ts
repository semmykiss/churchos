/* One-off demo polish: replace leftover "Test" meeting titles and odd clock
 * times with realistic past meetings. Safe to re-run: only rows whose title is
 * still literally "Test" are touched.
 *
 * Usage: node node_modules/tsx/dist/cli.mjs scripts/polish-demo-meetings.ts
 */
import { db } from "../src/server/db";

async function main() {
  const org = await db.organization.findFirst({ orderBy: { createdAt: "asc" } });
  if (!org) throw new Error("No organization found.");

  const past = await db.meeting.findMany({
    where: { orgId: org.id, status: "completed" },
    orderBy: { scheduledAt: "desc" },
  });

  const replacements = [
    { title: "Monthly leaders review", hour: 18, minute: 0 },
    { title: "December prayer planning", hour: 19, minute: 30 },
  ];
  let i = 0;
  for (const m of past) {
    if (m.title.trim().toLowerCase() !== "test") continue;
    const r = replacements[i % replacements.length];
    const at = new Date(m.scheduledAt);
    at.setHours(r.hour, r.minute, 0, 0);
    await db.meeting.update({ where: { id: m.id }, data: { title: r.title, scheduledAt: at } });
    console.log(`renamed ${m.id}: Test → ${r.title}`);
    i++;
  }
  if (i === 0) console.log("No leftover Test meetings found.");
  await db.$disconnect();
}

main().catch(async (e) => {
  console.error(e);
  await db.$disconnect();
  process.exit(1);
});
