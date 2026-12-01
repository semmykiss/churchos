// API smoke test: authenticates as a portal user and GETs each module root.
// Reports non-2xx responses with a short error body so failures are actionable.
const BASE = process.env.SMOKE_BASE ?? "http://localhost:3000";
const EMAIL = process.env.SMOKE_EMAIL ?? "david@gracechapel.demo";
const PASSWORD = process.env.SMOKE_PASSWORD ?? "grace2026";

let cookie = "";

async function req(path: string, init: RequestInit = {}) {
  const res = await fetch(`${BASE}${path}`, {
    ...init,
    headers: { ...(init.headers ?? {}), ...(cookie ? { cookie } : {}) },
    redirect: "manual",
  });
  const setCookie = res.headers.getSetCookie?.() ?? [];
  for (const c of setCookie) {
    const pair = c.split(";")[0];
    if (pair.startsWith("chms_session=") || pair.startsWith("session_")) cookie = pair;
  }
  return res;
}

async function main() {
  const login = await req("/api/v1/auth/login", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email: EMAIL, password: PASSWORD }),
  });
  if (!login.ok) {
    console.error(`LOGIN FAILED ${login.status}: ${await login.text()}`);
    process.exit(1);
  }
  console.log(`login ok (${EMAIL})`);

  const paths = [
    "/api/v1/auth/me",
    "/api/v1/people",
    "/api/v1/households",
    "/api/v1/groups",
    "/api/v1/events",
    "/api/v1/donations",
    "/api/v1/pledges",
    "/api/v1/batches",
    "/api/v1/recurring-gifts",
    "/api/v1/care-cases",
    "/api/v1/prayer-requests",
    "/api/v1/pipeline/board",
    "/api/v1/pipeline/needs-attention",
    "/api/v1/workflows",
    "/api/v1/documents",
    "/api/v1/documents/folders",
    "/api/v1/sermons",
    "/api/v1/sermons/series",
    "/api/v1/assets",
    "/api/v1/assets/bookings",
    "/api/v1/volunteer-roles",
    "/api/v1/assignments",
    "/api/v1/celebrations",
    "/api/v1/celebrations/upcoming",
    "/api/v1/meetings",
    "/api/v1/meetings/provider-status",
    "/api/v1/notifications",
    "/api/v1/notifications/unread-count",
    "/api/v1/messages",
    "/api/v1/whatsapp/overview",
    "/api/v1/whatsapp/contacts",
    "/api/v1/whatsapp/conversations",
    "/api/v1/whatsapp/templates",
    "/api/v1/whatsapp/broadcasts",
    "/api/v1/chat/conversations",
    "/api/v1/chat/directory/people",
    "/api/v1/reports/this-week",
    "/api/v1/reports/data-health",
    "/api/v1/reports/giving",
    "/api/v1/reports/attendance",
    "/api/v1/reports/groups",
    "/api/v1/reports/income-trend",
    "/api/v1/reports/trial-balance",
    "/api/v1/reports/statement-of-activities",
    "/api/v1/admin/members",
    "/api/v1/admin/roles",
    "/api/v1/admin/settings",
    "/api/v1/admin/access",
    "/api/v1/admin/integrations",
    "/api/v1/accounts",
    "/api/v1/funds",
    "/api/v1/budgets",
    "/api/v1/journal-entries",
    "/api/v1/bills",
    "/api/v1/vendors",
    "/api/v1/checkin/sessions",
    "/api/v1/checkin/rooms",
    "/api/v1/services",
    "/api/v1/registrations",
    "/api/v1/portal/me",
    "/api/v1/feature-flags/keys",
    "/api/v1/tags",
    "/api/v1/people/custom-fields",
    "/api/v1/people/v2/insights",
    "/api/v1/people/v2/options",
    "/api/v1/people/v2/views",
    "/api/v1/segments/preview",
    "/api/v1/serving/my-overview",
    "/api/v1/risk/flags",
    "/api/v1/volunteer-health",
    "/api/v1/payroll/profiles",
    "/api/v1/payroll/runs",
    "/api/v1/statements",
    "/api/v1/remittance-rules",
    "/api/v1/remittance-schedule",
    "/api/v1/messages",
    "/api/v1/ai/info",
    "/api/v1/ai/health",
  ];

  const failures: string[] = [];
  await Promise.all(
    paths.map(async (p) => {
      try {
        const res = await req(p);
        if (res.status >= 400) {
          const body = (await res.text()).slice(0, 220).replace(/\s+/g, " ");
          failures.push(`${res.status} ${p} :: ${body}`);
        }
      } catch (err) {
        failures.push(`ERR ${p} :: ${err instanceof Error ? err.message : String(err)}`);
      }
    }),
  );

  console.log(`\nchecked ${paths.length} endpoints, ${failures.length} failure(s)`);
  failures.sort().forEach((f) => console.log(`  ${f}`));
}

void main();

export {};
