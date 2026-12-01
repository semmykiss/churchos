/* SMTP diagnostic: read the org's stored email config and test the connection. */
import { db } from "../src/server/db";
import { j } from "../src/server/audit";
import { decryptField } from "../src/server/services/tenant/crypto";

async function main() {
  const org = await db.organization.findFirst({ select: { id: true, name: true, settings: true } });
  if (!org) throw new Error("No org");
  const settings = j<Record<string, unknown>>(org.settings, {});
  const cfg = (settings.emailIntegration ?? {}) as Record<string, unknown>;
  console.log("host:", cfg.host);
  console.log("port:", cfg.port, "secure:", cfg.secure);
  console.log("username:", cfg.username);
  console.log("fromEmail:", cfg.fromEmail, "fromName:", cfg.fromName);
  console.log("enabled:", cfg.enabled);
  console.log("hasPassword:", !!cfg.password, "passwordMask:", cfg.passwordMask ?? "(none)");
  console.log("lastVerifiedAt:", cfg.lastVerifiedAt ?? "(never)");
  console.log("lastVerifyError:", cfg.lastVerifyError ?? "(none)");

  // live connection test with the stored credentials
  if (cfg.enabled && cfg.host && cfg.username && cfg.password) {
    const nodemailer = (await import("nodemailer")).default;
    const pass = decryptField(String(cfg.password)) ?? "";
    const transport = nodemailer.createTransport({
      host: String(cfg.host),
      port: Number(cfg.port ?? 587),
      secure: cfg.secure === true,
      auth: { user: String(cfg.username), pass },
      connectionTimeout: 12000,
      greetingTimeout: 12000,
      tls: { rejectUnauthorized: false },
    });
    try {
      await transport.verify();
      console.log("VERIFY: OK â€” SMTP connection + auth succeeded");
    } catch (err: unknown) {
      console.log("VERIFY FAILED:", err instanceof Error ? err.message : err);
    }
  } else {
    console.log("Config incomplete â€” cannot test.");
  }
  await db.$disconnect();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
