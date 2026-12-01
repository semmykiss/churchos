/* SMTP fix: switch ZeptoMail to port 465 (implicit SSL) — 587 is blocked on
 * this network — and verify the connection + send a test email. */
import { db } from "../src/server/db";
import { j } from "../src/server/audit";
import { decryptField, encryptField } from "../src/server/services/tenant/crypto";

async function main() {
  const org = await db.organization.findFirst({ select: { id: true, name: true, settings: true } });
  if (!org) throw new Error("No org");
  const settings = j<Record<string, unknown>>(org.settings, {});
  const cfg = { ...((settings.emailIntegration ?? {}) as Record<string, unknown>) };

  cfg.port = 465;
  cfg.secure = true;
  // re-encrypt the password under the current key so the round-trip is clean
  const pass = decryptField(String(cfg.password)) ?? "";
  cfg.password = encryptField(pass);
  settings.emailIntegration = cfg;
  await db.organization.update({ where: { id: org.id }, data: { settings: JSON.stringify(settings) } });
  console.log("config updated → port 465, secure=true");

  // verify + send a test to the sender's own address
  const nodemailer = (await import("nodemailer")).default;
  const transport = nodemailer.createTransport({
    host: String(cfg.host),
    port: 465,
    secure: true,
    auth: { user: String(cfg.username), pass },
    connectionTimeout: 15000,
    greetingTimeout: 15000,
  });
  try {
    await transport.verify();
    console.log("VERIFY: OK — connected and authenticated with ZeptoMail");
    await transport.sendMail({
      from: cfg.fromName ? `"${cfg.fromName}" <${cfg.fromEmail}>` : String(cfg.fromEmail),
      to: String(cfg.fromEmail),
      subject: "ChurchOS — SMTP test (port 465)",
      text: `SMTP fixed: ZeptoMail on port 465 SSL. Sent ${new Date().toISOString()}.`,
    });
    console.log("TEST EMAIL SENT to", cfg.fromEmail);
    const merged = { ...settings, emailIntegration: { ...cfg, lastVerifiedAt: new Date().toISOString(), lastVerifyError: null } };
    await db.organization.update({ where: { id: org.id }, data: { settings: JSON.stringify(merged) } });
    console.log("lastVerifiedAt recorded");
  } catch (err: unknown) {
    console.log("VERIFY FAILED:", err instanceof Error ? err.message : err);
  }
  await db.$disconnect();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
