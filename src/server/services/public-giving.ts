import { randomUUID } from "crypto";
import { db } from "@/server/db";
import { audit, j } from "@/server/audit";
import { badRequest, notFound } from "@/server/http";
import { normalizeToE164 } from "@/lib/phone";
import type { SessionUser } from "@/server/permissions";
import { checkRate } from "@/server/services/documents/rate-limit";
import { stripeEnabled } from "@/server/services/stripe-provider";
import { assertOnlineGivingAllowed } from "@/server/services/tenant/onboarding";
import { emitEvent } from "@/server/services/api-platform";

/**
 * Public hosted giving (no session) — the /g/<slug> page.
 *
 * TENANT SAFETY: the org is resolved ONLY from the unique slug in the URL;
 * there is no client-supplied orgId. Suspended/archived churches cannot serve
 * the form or accept gifts. Amounts are validated server-side, methods are a
 * strict allowlist, every gift lands as pending for the accountant queue (the
 * same gate as the authenticated portal), and every write is audited with a
 * system actor labelled with the donor.
 *
 * No payment credentials are ever collected here — this is a declaration of
 * a gift. When Stripe is configured the church office finalizes card gifts;
 * in the default demo build nothing is charged (the UI says so explicitly).
 */

const MAX_CENTS = 50_000_000; // ₦500,000 per single public gift
const MIN_CENTS = 100; // ₦1

async function activeOrgBySlug(slug: string) {
  const org = await db.organization.findUnique({ where: { slug: slug.toLowerCase().trim() } });
  if (!org || org.status !== "active" || org.deletedAt !== null) {
    throw notFound("This giving page is not available.");
  }
  return org;
}

export async function publicGivingInfo(slug: string) {
  const org = await activeOrgBySlug(slug);
  const funds = await db.fund.findMany({
    where: { orgId: org.id, isActive: true },
    orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
    select: { id: true, name: true, type: true },
  });

  // Same KYC gate the authenticated giving module uses — report it as a
  // friendly status instead of throwing, so the page can explain itself.
  let enabled = true;
  let reason: string | null = null;
  try {
    await assertOnlineGivingAllowed(org.id);
  } catch (e) {
    enabled = false;
    reason = e instanceof Error ? e.message : "Online giving is not available yet.";
  }
  const settings = j<Record<string, unknown>>(org.settings, {});
  if (settings.publicGivingEnabled === false) {
    enabled = false;
    reason = "This church has turned off public giving for now.";
  }

  return {
    churchName: org.name,
    orgId: org.id,
    logoUrl: `/api/v1/branding/logo/${org.id}`,
    currency: org.currency,
    funds,
    enabled,
    reason,
    demo: !stripeEnabled(),
    maxCents: MAX_CENTS,
  };
}

/** Staff convenience: the shareable public giving URL for this church. */
export async function publicGivingLink(user: SessionUser) {
  const org = await db.organization.findUnique({ where: { id: user.orgId }, select: { slug: true } });
  if (!org) throw notFound("Church not found.");
  return { path: `/g/${org.slug}` };
}

export interface PublicGiftInput {
  amountCents?: string;
  fundId?: string;
  method?: string;
  frequency?: string;
  firstName?: string;
  lastName?: string;
  email?: string;
  phone?: string;
  message?: string;
  website?: string; // honeypot
}

export async function submitPublicGift(
  slug: string,
  input: PublicGiftInput,
  meta: { ip?: string; userAgent?: string },
) {
  await checkRate(`public-give:${meta.ip ?? "unknown"}`, 8, 60_000);
  const org = await activeOrgBySlug(slug);

  // Bot trap: pretend success so the bot learns nothing.
  if (String(input.website ?? "").trim()) {
    return { ok: true as const, donationId: null, message: "Thank you for your gift." };
  }

  await assertOnlineGivingAllowed(org.id);
  const settings = j<Record<string, unknown>>(org.settings, {});
  if (settings.publicGivingEnabled === false) throw notFound("This giving page is not available.");

  const amount = Math.round(Number(input.amountCents));
  if (!Number.isFinite(amount) || amount < MIN_CENTS || amount > MAX_CENTS) {
    throw badRequest(`Choose an amount between ₦1 and ₦500,000.`);
  }
  const fund = await db.fund.findFirst({ where: { id: input.fundId ?? "", orgId: org.id, isActive: true } });
  if (!fund) throw badRequest("Choose an active fund.");

  const method = (["card", "ach", "cash"].includes(input.method ?? "") ? input.method : "card") as "card" | "ach" | "cash";
  const firstName = String(input.firstName ?? "").trim().slice(0, 80);
  const lastName = String(input.lastName ?? "").trim().slice(0, 80);
  if (!firstName || !lastName) throw badRequest("Enter your first and last name.");
  const email = String(input.email ?? "").trim().toLowerCase().slice(0, 160) || null;
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw badRequest("Enter a valid email address, or leave it blank.");
  const phone = input.phone?.trim() ? normalizeToE164(input.phone) : null;
  const message = String(input.message ?? "").trim().slice(0, 400);
  const frequency = input.frequency === "monthly" ? "monthly" : "one_time";

  // Link the gift to an existing member when possible; otherwise create a
  // minimal person record so the church gains a contact (same intent as the
  // public connect card). Dedupe on email/phone within this tenant only.
  let person = await db.person.findFirst({
    where: {
      orgId: org.id,
      OR: [
        ...(email ? [{ email }] : []),
        ...(phone ? [{ phone }] : []),
      ],
    },
    orderBy: { createdAt: "asc" },
  });
  if (!person) {
    person = await db.person.create({
      data: {
        orgId: org.id,
        firstName,
        lastName,
        email,
        phone,
        status: "active",
        lifecycleStage: "guest",
        firstVisitAt: new Date(),
        lastActivityAt: new Date(),
      },
    });
    await audit({
      orgId: org.id,
      actorType: "system",
      actorLabel: `Public gift — ${firstName} ${lastName}`,
      action: "public.person.create",
      entityType: "person",
      entityId: person.id,
      after: { firstName, lastName, hasEmail: !!email, hasPhone: !!phone },
      ip: meta.ip,
      userAgent: meta.userAgent,
    });
  }

  // Mirror the portal's fee model; nothing is charged in demo mode.
  const feeCents = method === "card" ? Math.round(amount * 0.029) + 30 : method === "ach" ? Math.round(amount * 0.008) + 25 : 0;
  const donation = await db.donation.create({
    data: {
      orgId: org.id,
      personId: person.id,
      amountCents: amount,
      method,
      status: "pending",
      verificationStatus: "pending_verification",
      receivedOn: new Date(),
      source: "hosted_page",
      feeCents,
      netCents: amount - feeCents,
      memo: [`Public gift (${frequency})`, message].filter(Boolean).join(" — "),
      idempotencyKey: `public:${randomUUID()}`,
      createdByName: `${firstName} ${lastName}`,
    },
  });
  await db.donationSplit.create({
    data: { orgId: org.id, donationId: donation.id, fundId: fund.id, amountCents: amount },
  });
  await audit({
    orgId: org.id,
    actorType: "system",
    actorLabel: `Public donor — ${firstName} ${lastName}`,
    action: "public.gift.create",
    entityType: "donation",
    entityId: donation.id,
    after: { amountCents: amount, fundId: fund.id, method, status: "pending", source: "hosted_page", frequency },
    ip: meta.ip,
    userAgent: meta.userAgent,
  });

  emitEvent(org.id, "donation.created", {
    id: donation.id, amountCents: amount, fundId: fund.id, method, status: "pending",
    receivedOn: donation.receivedOn.toISOString(), source: "hosted_page",
  });
  return {
    ok: true as const,
    donationId: donation.id,
    message: "Thank you - your gift has been recorded. A receipt can be requested from the church office.",
  };
}
