/* One-off: restore the seeded demo password for a user (min-length bypass is
 * intentional — the documented demo credentials predate the 10-char policy).
 * Usage: bunx tsx scripts/reset-demo-password.ts <email> <password> */
import { db } from "../src/server/db";
import { hashPassword } from "../src/server/auth";

async function main() {
  const email = process.argv[2];
  const password = process.argv[3];
  if (!email || !password) {
    console.error("Usage: bunx tsx scripts/reset-demo-password.ts <email> <password>");
    process.exit(1);
  }
  const user = await db.user.findUnique({ where: { email }, select: { id: true } });
  if (!user) {
    console.error("No such user:", email);
    process.exit(1);
  }
  await db.user.update({ where: { id: user.id }, data: { passwordHash: hashPassword(password) } });
  console.log("Password reset for", email);
  await db.$disconnect();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
